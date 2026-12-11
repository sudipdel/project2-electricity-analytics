# Electricity Usage Analytics & Forecasting Engine

An interactive, in-browser SQLite (`sql.js`) analytics and forecasting engine analyzing 200 residential and commercial electricity consumers over 12 months, paired with a Java JDBC console runner.

## Live Demo
- **Web Dashboard:** `https://sudipdel.github.io/electricity-analytics-forecasting/`

## Features
- **Descriptive SQL:** Top 5 consumers (`RANK()`), month-over-month percentage change (`LAG()`), and residential vs. commercial totals (`GROUP BY`).
- **3-Layer Forecasting:** 3-month moving average, per-customer linear regression (`SUM`, `COUNT`), and seasonal index adjustment to project Month `N + 1`.
- **Accuracy & Anomaly Detection:** Dynamic holdout MAPE evaluation and `> 2σ` spike detection highlighted in red directly on the Chart.js curve.
- **Interactive Engine:**
  - Consumer search by ID or Name, Area/Type filters, and an **In Simple Words** plain-English summary.
  - **Live 15-Minute Smart Meter Simulator** (adds Meter `#201` alongside existing customers and unlocks charts once 4+ months arrive).
  - **Add My Meter Data** form for `.csv` / `.db` uploads with an automatic **Data Not Sufficient** validation screen.
  - Browser `IndexedDB` persistence, `.db` export, and SHA-256 hashed Admin PIN protection for delete/reset actions.

## Project Files
- `generate_db.py` — Generates `electricity.db` (200 customers × 12 months with summer peaks and deliberate spikes).
- `queries.sql` — All 7 descriptive, forecasting, MAPE, and anomaly SQL queries.
- `index.html`, `style.css`, `app.js` — Client-side `sql.js` + `Chart.js` dashboard.
- `SafetyNet.java` — Java JDBC console program reading `electricity.db` via `sqlite-jdbc`.

## How to Run Locally
1. **Web Dashboard:** Right-click `index.html` in VS Code → **Open with Live Server**.
2. **Regenerate Database:** `python generate_db.py`
3. **Java JDBC Console Check:**
   ```bash
   javac -cp ".;lib/*" SafetyNet.java
   java -cp ".;lib/*" SafetyNet