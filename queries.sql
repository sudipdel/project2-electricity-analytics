-- 1. Top 5 Consumers using RANK()
SELECT
    customer_id,
    name,
    type,
    area,
    total_units,
    consumption_rank
FROM (
    SELECT
        c.customer_id,
        c.name,
        c.type,
        c.area,
        ROUND(SUM(m.units), 2) AS total_units,
        RANK() OVER (ORDER BY SUM(m.units) DESC) AS consumption_rank
    FROM customers c
    JOIN monthly_usage m ON c.customer_id = m.customer_id
    GROUP BY c.customer_id, c.name, c.type, c.area
)
WHERE consumption_rank <= 5;


-- 2. Total Monthly Usage & Month-over-Month Change using LAG()
WITH monthly_totals AS (
    SELECT
        month_idx,
        ROUND(SUM(units), 2) AS total_units
    FROM monthly_usage
    GROUP BY month_idx
)
SELECT
    month_idx,
    total_units,
    LAG(total_units) OVER (ORDER BY month_idx) AS prev_month_units,
    ROUND(total_units - LAG(total_units) OVER (ORDER BY month_idx), 2) AS mom_change,
    ROUND(
        100.0 * (total_units - LAG(total_units) OVER (ORDER BY month_idx))
        / NULLIF(LAG(total_units) OVER (ORDER BY month_idx), 0),
        2
    ) AS mom_pct_change
FROM monthly_totals
ORDER BY month_idx;


-- 3. Residential vs Commercial Totals using GROUP BY
SELECT
    c.type,
    COUNT(DISTINCT c.customer_id) AS customer_count,
    ROUND(SUM(m.units), 2) AS total_units,
    ROUND(AVG(m.units), 2) AS avg_monthly_units
FROM customers c
JOIN monthly_usage m ON c.customer_id = m.customer_id
GROUP BY c.type;


-- 4. Layer 1 Forecast: 3-Month Moving Average per Customer (sample top 10 for Month 12)
WITH ma AS (
    SELECT
        customer_id,
        month_idx,
        units,
        ROUND(
            AVG(units) OVER (
                PARTITION BY customer_id
                ORDER BY month_idx
                ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
            ), 2
        ) AS moving_avg_3m
    FROM monthly_usage
)
SELECT * FROM ma
WHERE month_idx = 12
ORDER BY moving_avg_3m DESC
LIMIT 10;


-- 5. Layer 2 & 3 Forecast: Linear Regression + Seasonal Index (Projecting Month 13)
WITH stats AS (
    SELECT
        customer_id,
        COUNT(*) AS n,
        SUM(month_idx) AS sum_x,
        SUM(units) AS sum_y,
        SUM(month_idx * units) AS sum_xy,
        SUM(month_idx * month_idx) AS sum_x2
    FROM monthly_usage
    GROUP BY customer_id
),
regression AS (
    SELECT
        customer_id,
        (1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0) AS slope,
        (sum_y - ((1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0)) * sum_x) / n AS intercept
    FROM stats
),
seasonal_idx AS (
    SELECT
        month_idx,
        AVG(units) / (SELECT AVG(units) FROM monthly_usage) AS s_index
    FROM monthly_usage
    GROUP BY month_idx
)
SELECT
    c.customer_id,
    c.name,
    c.type,
    ROUND(r.slope * 13 + r.intercept, 2) AS trend_forecast_m13,
    ROUND((r.slope * 13 + r.intercept) * (SELECT s_index FROM seasonal_idx WHERE month_idx = 1), 2) AS seasonal_forecast_m13
FROM customers c
JOIN regression r ON c.customer_id = r.customer_id
ORDER BY seasonal_forecast_m13 DESC
LIMIT 10;


-- 6. Holdout Accuracy (MAPE): Train on Months 1-9, Forecast Months 10-12
WITH train_stats AS (
    SELECT
        customer_id,
        COUNT(*) AS n,
        SUM(month_idx) AS sum_x,
        SUM(units) AS sum_y,
        SUM(month_idx * units) AS sum_xy,
        SUM(month_idx * month_idx) AS sum_x2
    FROM monthly_usage
    WHERE month_idx <= 9
    GROUP BY customer_id
),
train_reg AS (
    SELECT
        customer_id,
        (1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0) AS slope,
        (sum_y - ((1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0)) * sum_x) / n AS intercept
    FROM train_stats
),
last_3m_avg AS (
    SELECT customer_id, AVG(units) AS ma3
    FROM monthly_usage
    WHERE month_idx BETWEEN 7 AND 9
    GROUP BY customer_id
),
seasonal_idx AS (
    SELECT
        month_idx,
        AVG(units) / (SELECT AVG(units) FROM monthly_usage) AS s_index
    FROM monthly_usage
    GROUP BY month_idx
),
eval AS (
    SELECT
        m.customer_id,
        m.month_idx,
        m.units AS actual,
        l.ma3 AS pred_ma,
        (r.slope * m.month_idx + r.intercept) AS pred_trend,
        (r.slope * m.month_idx + r.intercept) * s.s_index AS pred_seasonal
    FROM monthly_usage m
    JOIN train_reg r ON m.customer_id = r.customer_id
    JOIN last_3m_avg l ON m.customer_id = l.customer_id
    JOIN seasonal_idx s ON m.month_idx = s.month_idx
    WHERE m.month_idx >= 10
)
SELECT
    ROUND(100.0 * AVG(ABS(actual - pred_ma) / NULLIF(actual, 0)), 2) AS mape_moving_avg_pct,
    ROUND(100.0 * AVG(ABS(actual - pred_trend) / NULLIF(actual, 0)), 2) AS mape_linear_trend_pct,
    ROUND(100.0 * AVG(ABS(actual - pred_seasonal) / NULLIF(actual, 0)), 2) AS mape_seasonal_pct
FROM eval;


-- 7. Anomaly Detection (> 2 Standard Deviations from Seasonal Forecast)
WITH stats AS (
    SELECT
        customer_id,
        COUNT(*) AS n,
        SUM(month_idx) AS sum_x,
        SUM(units) AS sum_y,
        SUM(month_idx * units) AS sum_xy,
        SUM(month_idx * month_idx) AS sum_x2
    FROM monthly_usage
    GROUP BY customer_id
),
regression AS (
    SELECT
        customer_id,
        (1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0) AS slope,
        (sum_y - ((1.0 * n * sum_xy - 1.0 * sum_x * sum_y)
            / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0)) * sum_x) / n AS intercept
    FROM stats
),
seasonal_idx AS (
    SELECT
        month_idx,
        AVG(units) / (SELECT AVG(units) FROM monthly_usage) AS s_index
    FROM monthly_usage
    GROUP BY month_idx
),
residuals AS (
    SELECT
        m.customer_id,
        m.month_idx,
        m.units AS actual,
        (r.slope * m.month_idx + r.intercept) * s.s_index AS forecast,
        m.units - ((r.slope * m.month_idx + r.intercept) * s.s_index) AS residual
    FROM monthly_usage m
    JOIN regression r ON m.customer_id = r.customer_id
    JOIN seasonal_idx s ON m.month_idx = s.month_idx
),
customer_sigma AS (
    SELECT
        customer_id,
        AVG(residual) AS mean_res,
        SQRT(MAX(0.0, AVG(residual * residual) - AVG(residual) * AVG(residual))) AS std_res
    FROM residuals
    GROUP BY customer_id
)
SELECT
    c.customer_id,
    c.name,
    c.type,
    res.month_idx,
    ROUND(res.actual, 2) AS actual_units,
    ROUND(res.forecast, 2) AS expected_units,
    ROUND((res.residual - cs.mean_res) / NULLIF(cs.std_res, 0), 2) AS z_score
FROM residuals res
JOIN customer_sigma cs ON res.customer_id = cs.customer_id
JOIN customers c ON res.customer_id = c.customer_id
WHERE ABS(res.residual - cs.mean_res) > 2.0 * cs.std_res
ORDER BY ABS(z_score) DESC
LIMIT 15;