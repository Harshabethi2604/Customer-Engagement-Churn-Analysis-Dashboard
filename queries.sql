-- Question 1

SELECT
    p.plan_name,
    p.plan_tier,
    COUNT(DISTINCT s.customer_id) AS active_customers,
    ROUND(AVG(s.mrr_usd), 2)AS avg_mrr_usd,
    ROUND(COUNT(st.ticket_id)::NUMERIC / NULLIF(COUNT(DISTINCT s.customer_id) * 6, 0), 4) AS ticket_rate
FROM plans p
JOIN subscriptions s  ON s.plan_id     = p.plan_id        AND s.status   = 'active'
JOIN customers c      ON c.customer_id = s.customer_id    AND c.is_active = TRUE
LEFT JOIN support_tickets st ON st.customer_id = s.customer_id
                             AND st.created_at >= NOW() - INTERVAL '6 months'
GROUP BY p.plan_id, p.plan_name, p.plan_tier
ORDER BY avg_mrr_usd DESC;


-- Question 2

SELECT
    c.customer_id, c.company_name, p.plan_tier,
    SUM(bi.amount_usd) AS ltv_usd,
    RANK() OVER (PARTITION BY p.plan_tier ORDER BY SUM(bi.amount_usd) DESC)  AS rank_in_tier,
    ROUND(AVG(SUM(bi.amount_usd)) OVER (PARTITION BY p.plan_tier), 2)   AS tier_avg_ltv,
    ROUND((SUM(bi.amount_usd) - AVG(SUM(bi.amount_usd)) OVER (PARTITION BY p.plan_tier))
        / NULLIF(AVG(SUM(bi.amount_usd)) OVER (PARTITION BY p.plan_tier), 0) * 100, 2) AS pct_diff
FROM customers c
JOIN subscriptions s ON s.customer_id  = c.customer_id
JOIN plans p ON p.plan_id      = s.plan_id
JOIN billing_invoices bi ON bi.customer_id = c.customer_id
GROUP BY c.customer_id, c.company_name, p.plan_tier
ORDER BY p.plan_tier, rank_in_tier;


-- Question 3

WITH downgrades AS (
    SELECT s_new.customer_id, s_new.plan_id AS current_plan_id,
           s_new.start_date AS downgrade_date, s_old.plan_id AS previous_plan_id
    FROM subscriptions s_new
    JOIN subscriptions s_old ON s_old.customer_id = s_new.customer_id AND s_old.end_date = s_new.start_date
    JOIN plans p_new ON p_new.plan_id = s_new.plan_id
    JOIN plans p_old ON p_old.plan_id = s_old.plan_id
    WHERE s_new.start_date >= NOW() - INTERVAL '90 days'
      AND p_new.monthly_price_usd < p_old.monthly_price_usd
),
ticket_counts AS (
    SELECT d.customer_id, d.downgrade_date, COUNT(st.ticket_id) AS tickets_before_downgrade
    FROM downgrades d
    JOIN support_tickets st ON st.customer_id = d.customer_id
                            AND st.created_at BETWEEN d.downgrade_date - INTERVAL '30 days' AND d.downgrade_date
    GROUP BY d.customer_id, d.downgrade_date
    HAVING COUNT(st.ticket_id) > 3
)
SELECT c.customer_id, c.company_name, tc.downgrade_date, tc.tickets_before_downgrade,
       p_cur.plan_name AS current_plan, p_prev.plan_name AS previous_plan
FROM ticket_counts tc
JOIN downgrades d   ON d.customer_id  = tc.customer_id
JOIN customers c    ON c.customer_id  = tc.customer_id
JOIN plans p_cur    ON p_cur.plan_id  = d.current_plan_id
JOIN plans p_prev   ON p_prev.plan_id = d.previous_plan_id
ORDER BY tc.tickets_before_downgrade DESC;

-- Question 4 

WITH monthly AS (
    SELECT p.plan_tier, DATE_TRUNC('month', s.start_date) AS month,
           COUNT(CASE WHEN s.status != 'cancelled' THEN 1 END) AS new_subs,
           COUNT(CASE WHEN s.status  = 'cancelled' THEN 1 END) AS churned
    FROM subscriptions s
    JOIN plans p ON p.plan_id = s.plan_id
    GROUP BY p.plan_tier, DATE_TRUNC('month', s.start_date)
),
with_growth AS (
    SELECT *, LAG(new_subs) OVER (PARTITION BY plan_tier ORDER BY month) AS prev_new_subs,
           ROUND(AVG(churned) OVER (PARTITION BY plan_tier ORDER BY month ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2) AS rolling_3m_avg_churn
    FROM monthly
)
SELECT plan_tier, month, new_subs, churned,
       ROUND((new_subs - prev_new_subs)::NUMERIC / NULLIF(prev_new_subs, 0) * 100, 2) AS mom_growth_pct,
       rolling_3m_avg_churn,
       CASE WHEN churned > 2 * rolling_3m_avg_churn THEN 'FLAG' ELSE '' END AS churn_flag
FROM with_growth
ORDER BY plan_tier, month;



-- Question 5

SELECT
    c1.customer_id AS c1_id, c1.company_name AS c1_name,
    c2.customer_id AS c2_id, c2.company_name AS c2_name,
    CASE WHEN LOWER(TRIM(c1.company_name)) = LOWER(TRIM(c2.company_name)) THEN 'name_match' ELSE '' END AS name_match,
    CASE WHEN SPLIT_PART(c1.contact_email,'@',2) = SPLIT_PART(c2.contact_email,'@',2) THEN 'domain_match' ELSE '' END AS domain_match,
    CASE WHEN EXISTS (
        SELECT 1 FROM team_members t1
        JOIN team_members t2 ON LOWER(t1.email) = LOWER(t2.email)
        WHERE t1.customer_id = c1.customer_id AND t2.customer_id = c2.customer_id
    ) THEN 'shared_member' ELSE '' END AS shared_member
FROM customers c1
JOIN customers c2 ON c2.customer_id > c1.customer_id
WHERE LOWER(TRIM(c1.company_name)) = LOWER(TRIM(c2.company_name))
   OR SPLIT_PART(c1.contact_email,'@',2) = SPLIT_PART(c2.contact_email,'@',2)
   OR EXISTS (
        SELECT 1 FROM team_members t1
        JOIN team_members t2 ON LOWER(t1.email) = LOWER(t2.email)
        WHERE t1.customer_id = c1.customer_id AND t2.customer_id = c2.customer_id
   )
ORDER BY c1.customer_id;

-----in Qn5 i used trim to remove spaces and also changes into lower cases  using lower then "Acme Labs " and "Acme Labs" → both become "acme labs"
            --i split the email at @ and take the part after it i got same company names
		--  If the same person's email appears under two different customer accounts then those accounts are probably duplicates 
