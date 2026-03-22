db = db.getSiblingDB('nimbus_events');

const normalise = [
  { $addFields: {
    _uid: { $ifNull: ["$member_id", { $ifNull: ["$userId", "$userID"] }] },
    _cid: { $toInt: { $ifNull: [{ $toString: "$customer_id" }, { $ifNull: [{ $toString: "$customerId" }, { $toString: "$customerID" }] }] } },
    _ts:  { $cond: [{ $eq: [{ $type: "$timestamp" }, "date"] }, "$timestamp", { $dateFromString: { dateString: "$timestamp", onError: null, onNull: null } }] }
  }},
  { $match: { _uid: { $ne: null }, _ts: { $ne: null } } }
];

// --- Question 1 ---
print("\n--- Question 1 ---");
db.user_activity_logs.aggregate([
  ...normalise,
  { $lookup: { from: "customers", localField: "_cid", foreignField: "customer_id", as: "_c" } },
  { $addFields: {
    tier:    { $ifNull: [{ $arrayElemAt: ["$_c.subscription_tier", 0] }, "unknown"] },
    yr_week: { $concat: [{ $toString: { $isoWeekYear: "$_ts" } }, "-W", { $toString: { $isoWeek: "$_ts" } }] }
  }},
  { $group: { _id: { uid: "$_uid", week: "$yr_week", tier: "$tier" }, sessions: { $sum: 1 },
              durs: { $push: { $cond: [{ $isNumber: "$session_duration_sec" }, "$session_duration_sec", "$$REMOVE"] } } } },
  { $group: { _id: "$_id.tier", avg_sessions: { $avg: "$sessions" }, all_durs: { $push: "$durs" } } },
  { $addFields: { all_durs: { $reduce: { input: "$all_durs", initialValue: [], in: { $concatArrays: ["$$value", "$$this"] } } } } },
  { $unwind: "$all_durs" },
  { $sort: { "_id": 1, "all_durs": 1 } },
  { $group: { _id: "$_id", avg_sessions: { $first: "$avg_sessions" }, durs: { $push: "$all_durs" } } },
  { $addFields: { n: { $size: "$durs" } } },
  { $project: { _id: 0, tier: "$_id",
    avg_sessions_per_user_per_week: { $round: ["$avg_sessions", 2] },
    p25_sec: { $arrayElemAt: ["$durs", { $floor: { $multiply: [0.25, { $subtract: ["$n", 1] }] } }] },
    p50_sec: { $arrayElemAt: ["$durs", { $floor: { $multiply: [0.50, { $subtract: ["$n", 1] }] } }] },
    p75_sec: { $arrayElemAt: ["$durs", { $floor: { $multiply: [0.75, { $subtract: ["$n", 1] }] } }] } } },
  { $sort: { tier: 1 } }
], { allowDiskUse: true }).forEach(printjson);




// --- Question 2 ---
print("\n--- Question 2 ---");
const dau = db.user_activity_logs.aggregate([
  ...normalise,
  { $match: { event_type: "feature_click", feature: { $exists: true } } },
  { $group: { _id: { feat: "$feature", day: { $dateToString: { format: "%Y-%m-%d", date: "$_ts" } }, uid: "$_uid" } } },
  { $group: { _id: { feat: "$_id.feat", day: "$_id.day" }, dau: { $sum: 1 } } },
  { $group: { _id: "$_id.feat", avg_dau: { $avg: "$dau" }, peak_dau: { $max: "$dau" } } }
], { allowDiskUse: true }).toArray();

const ret = db.user_activity_logs.aggregate([
  ...normalise,
  { $match: { event_type: "feature_click", feature: { $exists: true } } },
  { $group: { _id: { uid: "$_uid", feat: "$feature" }, first: { $min: "$_ts" }, all: { $push: "$_ts" } } },
  { $addFields: { retained: { $anyElementTrue: { $map: { input: "$all", as: "t",
      in: { $and: [{ $gt: ["$$t", "$first"] }, { $lte: [{ $subtract: ["$$t", "$first"] }, 604800000] }] } } } } } },
  { $group: { _id: "$_id.feat", total: { $sum: 1 }, retained: { $sum: { $cond: ["$retained", 1, 0] } } } },
  { $project: { total: 1, retained: 1, retention_pct: { $round: [{ $multiply: [{ $divide: ["$retained", "$total"] }, 100] }, 2] } } }
], { allowDiskUse: true }).toArray();

const retMap = {};
ret.forEach(r => retMap[r._id] = r);
dau.forEach(d => printjson({
  feature: d._id,
  avg_dau: Math.round(d.avg_dau * 100) / 100,
  peak_dau: d.peak_dau,
  retained_users_7d: (retMap[d._id] || {}).retained || null,
  retention_rate_7d_pct: (retMap[d._id] || {}).retention_pct || null
}));




// --- Question 3 ---
print("\n--- Question 3 ---");
db.onboarding_events.aggregate([
  { $addFields: { _uid: { $ifNull: ["$member_id", "$memberId"] } } },
  { $match: { step: { $in: ["signup", "first_login", "workspace_created", "first_project", "invited_teammate"] } } },
  { $group: { _id: { uid: "$_uid", step: "$step" }, ts: { $min: "$timestamp" } } },
  { $group: { _id: "$_id.uid", steps: { $push: { k: "$_id.step", v: "$ts" } } } },
  { $addFields: { s: { $arrayToObject: "$steps" } } },
  { $addFields: {
    t01: { $cond: [{ $and: ["$s.signup", "$s.first_login"] },            { $divide: [{ $subtract: ["$s.first_login", "$s.signup"] }, 1000] }, null] },
    t12: { $cond: [{ $and: ["$s.first_login", "$s.workspace_created"] }, { $divide: [{ $subtract: ["$s.workspace_created", "$s.first_login"] }, 1000] }, null] },
    t23: { $cond: [{ $and: ["$s.workspace_created", "$s.first_project"] }, { $divide: [{ $subtract: ["$s.first_project", "$s.workspace_created"] }, 1000] }, null] },
    t34: { $cond: [{ $and: ["$s.first_project", "$s.invited_teammate"] }, { $divide: [{ $subtract: ["$s.invited_teammate", "$s.first_project"] }, 1000] }, null] }
  }},
  { $group: { _id: null,
    n0: { $sum: { $cond: ["$s.signup", 1, 0] } }, n1: { $sum: { $cond: ["$s.first_login", 1, 0] } },
    n2: { $sum: { $cond: ["$s.workspace_created", 1, 0] } }, n3: { $sum: { $cond: ["$s.first_project", 1, 0] } },
    n4: { $sum: { $cond: ["$s.invited_teammate", 1, 0] } },
    t01: { $push: "$t01" }, t12: { $push: "$t12" }, t23: { $push: "$t23" }, t34: { $push: "$t34" }
  }},
  { $addFields: {
    t01: { $filter: { input: "$t01", cond: { $ne: ["$$this", null] } } },
    t12: { $filter: { input: "$t12", cond: { $ne: ["$$this", null] } } },
    t23: { $filter: { input: "$t23", cond: { $ne: ["$$this", null] } } },
    t34: { $filter: { input: "$t34", cond: { $ne: ["$$this", null] } } }
  }},
  { $project: { _id: 0,
    funnel: { signup: "$n0", first_login: "$n1", workspace_created: "$n2", first_project: "$n3", invited_teammate: "$n4" },
    dropoff_pct: {
      signup_to_first_login:              { $round: [{ $multiply: [{ $subtract: [1, { $divide: ["$n1", "$n0"] }] }, 100] }, 2] },
      first_login_to_workspace_created:   { $round: [{ $multiply: [{ $subtract: [1, { $divide: ["$n2", "$n1"] }] }, 100] }, 2] },
      workspace_created_to_first_project: { $round: [{ $multiply: [{ $subtract: [1, { $divide: ["$n3", "$n2"] }] }, 100] }, 2] },
      first_project_to_invited_teammate:  { $round: [{ $multiply: [{ $subtract: [1, { $divide: ["$n4", "$n3"] }] }, 100] }, 2] }
    },
    median_sec: {
      signup_to_first_login:              { $arrayElemAt: ["$t01", { $floor: { $divide: [{ $size: "$t01" }, 2] } }] },
      first_login_to_workspace_created:   { $arrayElemAt: ["$t12", { $floor: { $divide: [{ $size: "$t12" }, 2] } }] },
      workspace_created_to_first_project: { $arrayElemAt: ["$t23", { $floor: { $divide: [{ $size: "$t23" }, 2] } }] },
      first_project_to_invited_teammate:  { $arrayElemAt: ["$t34", { $floor: { $divide: [{ $size: "$t34" }, 2] } }] }
    }
  }}
], { allowDiskUse: true }).forEach(printjson);




// --- Question 4 ---
print("\n--- Question 4 ---");
db.user_activity_logs.aggregate([
  ...normalise,
  { $lookup: { from: "sql_free_tier_customers", localField: "_cid", foreignField: "customer_id", as: "_sql" } },
  { $match: { "_sql.0": { $exists: true } } },
  { $group: { _id: { uid: "$_uid", cid: "$_cid", type: "$event_type", ts: "$_ts" }, dur: { $first: "$session_duration_sec" } } },
  { $group: { _id: { uid: "$_id.uid", cid: "$_id.cid" },
    days:        { $addToSet: { $dateToString: { format: "%Y-%m-%d", date: "$_id.ts" } } },
    events:      { $sum: 1 },
    feat_clicks: { $sum: { $cond: [{ $eq: ["$_id.type", "feature_click"]   }, 1, 0] } },
    report_gen:  { $sum: { $cond: [{ $eq: ["$_id.type", "report_generate"] }, 1, 0] } },
    imports:     { $sum: { $cond: [{ $eq: ["$_id.type", "import"]          }, 1, 0] } },
    shares:      { $sum: { $cond: [{ $eq: ["$_id.type", "share"]           }, 1, 0] } },
    total_dur:   { $sum: { $cond: [{ $isNumber: "$dur" }, "$dur", 0] } }
  }},
  { $addFields: { days: { $size: "$days" } } },
  { $addFields: { score: { $round: [{ $add: [
    { $multiply: ["$days",         3  ] }, { $multiply: ["$events",      0.5] },
    { $multiply: ["$feat_clicks",  2  ] }, { $multiply: [{ $divide: ["$total_dur", 3600] }, 1] },
    { $multiply: ["$report_gen",   5  ] }, { $multiply: ["$imports",     3  ] },
    { $multiply: ["$shares",       2  ] }
  ] }, 2] } },
  { $sort: { score: -1 } },
  { $limit: 20 },
  { $project: { _id: 0, member_id: "$_id.uid", customer_id: "$_id.cid",
    engagement_score: "$score", days_active: "$days", total_events: "$events",
    feature_clicks: "$feat_clicks", report_generates: "$report_gen",
    imports: 1, shares: 1, session_hrs: { $round: [{ $divide: ["$total_dur", 3600] }, 2] } } }
], { allowDiskUse: true }).forEach(printjson);
