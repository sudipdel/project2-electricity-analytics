const ADMIN_PIN_HASH = "44007e3a050cb48bc9d7c73da136b71817a953050c279740c9a90dc39ee818f9";
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
} // Change this PIN anytime
const IDB_NAME = "ElectricityEngineStore";
const IDB_STORE = "sqlite_blobs";
const IDB_KEY = "active_db";

let SQL = null;
let db = null;
let trendChart = null;
let splitChart = null;
let simTimer = null;
let isAdminUnlocked = false;

// --- Laptop IndexedDB Persistence ---
function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDbToLaptopStorage() {
  if (!db) return;
  const idb = await openIdb();
  const tx = idb.transaction(IDB_STORE, "readwrite");
  tx.objectStore(IDB_STORE).put(db.export(), IDB_KEY);
}

async function loadDbFromLaptopStorage() {
  try {
    const idb = await openIdb();
    return await new Promise(resolve => {
      const req = idb.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

// --- Helpers ---
function queryRows(sql) {
  const res = db.exec(sql);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => Object.fromEntries(columns.map((col, i) => [col, row[i]])));
}

function fmt(num) {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return "--";
  return Number(num).toLocaleString("en-IN", { maximumFractionDigits: 1 });
}

function escapeSql(val) {
  return String(val).replace(/'/g, "''");
}

function showInsufficientScreen(reason, isSimulating = false, progressPct = 0, progressText = "") {
  document.getElementById("dashboardContent").classList.add("hidden");
  document.getElementById("insufficientScreen").classList.remove("hidden");
  document.getElementById("insufficientReason").textContent = reason;

  const progWrap = document.getElementById("simProgressWrap");
  if (isSimulating) {
    progWrap.classList.remove("hidden");
    document.getElementById("simProgressFill").style.width = `${progressPct}%`;
    document.getElementById("simProgressText").textContent = progressText;
  } else {
    progWrap.classList.add("hidden");
  }
}

function showDashboardScreen() {
  document.getElementById("insufficientScreen").classList.add("hidden");
  document.getElementById("dashboardContent").classList.remove("hidden");
}

function getFilterClause() {
  const cust = document.getElementById("customerFilter").value;
  const area = document.getElementById("areaFilter").value;
  const type = document.getElementById("typeFilter").value;
  const parts = [];
  if (cust !== "ALL") parts.push(`c.customer_id = ${parseInt(cust, 10)}`);
  if (area !== "ALL") parts.push(`c.area = '${escapeSql(area)}'`);
  if (type !== "ALL") parts.push(`c.type = '${escapeSql(type)}'`);
  return parts.length ? `WHERE ${parts.join(" AND ")}` : "";
}

// --- Initialization ---
async function init() {
  SQL = await initSqlJs({
    locateFile: file => `https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/${file}`
  });

  const savedBytes = await loadDbFromLaptopStorage();
  if (savedBytes) {
    db = new SQL.Database(new Uint8Array(savedBytes));
    onDatabaseLoaded("Saved Laptop Storage");
  } else {
    await loadDefaultDb();
  }
  wireEvents();
}

async function loadDefaultDb() {
  stopSimulator();
  const resp = await fetch("electricity.db");
  const buf = await resp.arrayBuffer();
  db = new SQL.Database(new Uint8Array(buf));
  await saveDbToLaptopStorage();
  onDatabaseLoaded("Default Dataset (electricity.db)");
}

function onDatabaseLoaded(label) {
  let counts;
  try {
    counts = queryRows(`
      SELECT
        (SELECT COUNT(*) FROM customers) AS cust_cnt,
        (SELECT COUNT(*) FROM monthly_usage) AS row_cnt,
        (SELECT COUNT(DISTINCT month_idx) FROM monthly_usage) AS month_cnt
    `)[0];
  } catch {
    document.getElementById("datasetStatus").textContent = `${label} • Invalid schema`;
    showInsufficientScreen("This database is missing 'customers' and 'monthly_usage' tables.");
    return;
  }

  document.getElementById("datasetStatus").textContent =
    `${label} • ${counts.cust_cnt} customers • ${counts.row_cnt} readings`;

  if (!counts.cust_cnt || counts.month_cnt < 4) {
    showInsufficientScreen(
      `Only ${counts.month_cnt || 0} month(s) found. At least 4 months are required for forecasting.`
    );
    return;
  }

  showDashboardScreen();
  populateFilterDropdowns();
  refreshDashboard();
}

function populateFilterDropdowns() {
  const prevCust = document.getElementById("customerFilter").value;
  const areas = queryRows("SELECT DISTINCT area FROM customers ORDER BY area;");
  document.getElementById("areaFilter").innerHTML =
    `<option value="ALL">All Areas</option>` +
    areas.map(a => `<option value="${a.area}">${a.area}</option>`).join("");

  const custs = queryRows("SELECT customer_id, name, area FROM customers ORDER BY customer_id;");
  document.getElementById("customerFilter").innerHTML =
    `<option value="ALL">All ${custs.length} Customers</option>` +
    custs.map(c => `<option value="${c.customer_id}">#${c.customer_id} — ${c.name} (${c.area})</option>`).join("");

  if ([...document.getElementById("customerFilter").options].some(o => o.value === prevCust)) {
    document.getElementById("customerFilter").value = prevCust;
  }
}

function refreshDashboard() {
  const whereClause = getFilterClause();
  const method = document.getElementById("methodSelect").value;
  const custId = document.getElementById("customerFilter").value;

  const meta = queryRows(`
    SELECT COUNT(DISTINCT m.month_idx) AS month_cnt, MAX(m.month_idx) AS max_m
    FROM monthly_usage m
    JOIN customers c ON c.customer_id = m.customer_id
    ${whereClause};
  `)[0];

  if (!meta || meta.month_cnt < 4) {
    showInsufficientScreen(
      `Selected customer/filter has only ${meta?.month_cnt || 0} month(s) of readings. At least 4 months are needed for forecasting.`
    );
    return;
  }

  showDashboardScreen();

  const maxM = meta.max_m;
  const nextM = maxM + 1;
  const holdoutCount = maxM >= 8 ? 3 : Math.max(1, Math.floor(maxM / 4));
  const trainEnd = maxM - holdoutCount;
  const maStart = Math.max(1, maxM - 2);
  const nextCalMonth = ((nextM - 1) % 12) + 1;

  // 1. Monthly actuals + MoM via LAG()
  const monthly = queryRows(`
    WITH totals AS (
      SELECT m.month_idx, ROUND(SUM(m.units), 2) AS total_units
      FROM monthly_usage m
      JOIN customers c ON c.customer_id = m.customer_id
      ${whereClause}
      GROUP BY m.month_idx
    )
    SELECT month_idx, total_units,
           ROUND(100.0 * (total_units - LAG(total_units) OVER (ORDER BY month_idx))
           / NULLIF(LAG(total_units) OVER (ORDER BY month_idx), 0), 2) AS mom_pct
    FROM totals ORDER BY month_idx;
  `);

// 2. Forecasts for Next Month (N + 1) using Deseasonalized Regression
  const nextPred = queryRows(`
    WITH filtered AS (
      SELECT m.customer_id, m.month_idx, m.units
      FROM monthly_usage m
      JOIN customers c ON c.customer_id = m.customer_id
      ${whereClause}
    ),
    s_idx AS (
      SELECT ((month_idx - 1) % 12) + 1 AS cal_m,
             AVG(units) / NULLIF((SELECT AVG(units) FROM filtered), 0) AS s_index
      FROM filtered GROUP BY cal_m
    ),
    deseas AS (
      SELECT f.customer_id, f.month_idx,
             f.units / NULLIF(COALESCE(s.s_index, 1.0), 0) AS d_units
      FROM filtered f
      LEFT JOIN s_idx s ON ((f.month_idx - 1) % 12) + 1 = s.cal_m
    ),
    stats_raw AS (
      SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(units) AS sum_y,
             SUM(month_idx * units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
      FROM filtered GROUP BY customer_id
    ),
    reg_raw AS (
      SELECT customer_id,
             COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) AS slope,
             (sum_y - COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) * sum_x) / n AS intercept
      FROM stats_raw
    ),
    stats_deseas AS (
      SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(d_units) AS sum_y,
             SUM(month_idx * d_units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
      FROM deseas GROUP BY customer_id
    ),
    reg_deseas AS (
      SELECT customer_id,
             COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) AS slope,
             (sum_y - COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) * sum_x) / n AS intercept
      FROM stats_deseas
    ),
    ma3 AS (
      SELECT customer_id, AVG(units) AS val FROM filtered WHERE month_idx >= ${maStart} GROUP BY customer_id
    ),
    s_next AS (
      SELECT COALESCE((SELECT s_index FROM s_idx WHERE cal_m = ${nextCalMonth}), 1.0) AS idx
    )
    SELECT
      ROUND(SUM(ma3.val), 2) AS pred_ma,
      ROUND(SUM(MAX(0, rr.slope * ${nextM} + rr.intercept)), 2) AS pred_linear,
      ROUND(SUM(MAX(0, (rd.slope * ${nextM} + rd.intercept) * s_next.idx)), 2) AS pred_seasonal
    FROM reg_raw rr
    JOIN reg_deseas rd ON rr.customer_id = rd.customer_id
    JOIN ma3 ON rr.customer_id = ma3.customer_id
    CROSS JOIN s_next;
  `)[0];

  // 3. Dynamic Holdout MAPE (Deseasonalized Seasonal + Trend)
  const mapeRow = queryRows(`
    WITH filtered AS (
      SELECT m.customer_id, m.month_idx, m.units
      FROM monthly_usage m
      JOIN customers c ON c.customer_id = m.customer_id
      ${whereClause}
    ),
    s_idx AS (
      SELECT ((month_idx - 1) % 12) + 1 AS cal_m,
             AVG(units) / NULLIF((SELECT AVG(units) FROM filtered), 0) AS s_index
      FROM filtered GROUP BY cal_m
    ),
    deseas AS (
      SELECT f.customer_id, f.month_idx,
             f.units / NULLIF(COALESCE(s.s_index, 1.0), 0) AS d_units
      FROM filtered f
      LEFT JOIN s_idx s ON ((f.month_idx - 1) % 12) + 1 = s.cal_m
    ),
    train_raw AS (
      SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(units) AS sum_y,
             SUM(month_idx * units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
      FROM filtered WHERE month_idx <= ${trainEnd} GROUP BY customer_id
    ),
    reg_raw AS (
      SELECT customer_id,
             COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) AS slope,
             (sum_y - COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) * sum_x) / n AS intercept
      FROM train_raw
    ),
    train_deseas AS (
      SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(d_units) AS sum_y,
             SUM(month_idx * d_units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
      FROM deseas WHERE month_idx <= ${trainEnd} GROUP BY customer_id
    ),
    reg_deseas AS (
      SELECT customer_id,
             COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) AS slope,
             (sum_y - COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) * sum_x) / n AS intercept
      FROM train_deseas
    ),
    last_3m AS (
      SELECT customer_id, AVG(units) AS ma3
      FROM filtered WHERE month_idx BETWEEN ${Math.max(1, trainEnd - 2)} AND ${trainEnd}
      GROUP BY customer_id
    ),
    eval AS (
      SELECT f.units AS actual, l.ma3 AS pred_ma,
             (rr.slope * f.month_idx + rr.intercept) AS pred_linear,
             (rd.slope * f.month_idx + rd.intercept) * COALESCE(s.s_index, 1.0) AS pred_seasonal
      FROM filtered f
      JOIN reg_raw rr ON f.customer_id = rr.customer_id
      JOIN reg_deseas rd ON f.customer_id = rd.customer_id
      JOIN last_3m l ON f.customer_id = l.customer_id
      LEFT JOIN s_idx s ON ((f.month_idx - 1) % 12) + 1 = s.cal_m
      WHERE f.month_idx > ${trainEnd}
    )
    SELECT
      ROUND(100.0 * AVG(ABS(actual - pred_ma) / NULLIF(actual, 0)), 2) AS mape_ma,
      ROUND(100.0 * AVG(ABS(actual - pred_linear) / NULLIF(actual, 0)), 2) AS mape_linear,
      ROUND(100.0 * AVG(ABS(actual - pred_seasonal) / NULLIF(actual, 0)), 2) AS mape_seasonal
    FROM eval;
  `)[0];

  // 4. Anomaly Detection (> 2 sigma) — computed BEFORE chart so we highlight spikes on the graph!
  const anomalyRows = queryRows(`
    WITH filtered AS (
      SELECT m.customer_id, m.month_idx, m.units
      FROM monthly_usage m
      JOIN customers c ON c.customer_id = m.customer_id
      ${whereClause}
    ),
    stats AS (
      SELECT customer_id, COUNT(*) AS n, SUM(month_idx) AS sum_x, SUM(units) AS sum_y,
             SUM(month_idx * units) AS sum_xy, SUM(month_idx * month_idx) AS sum_x2
      FROM filtered GROUP BY customer_id
    ),
    reg AS (
      SELECT customer_id,
             COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) AS slope,
             (sum_y - COALESCE((1.0 * n * sum_xy - 1.0 * sum_x * sum_y) / NULLIF(1.0 * n * sum_x2 - 1.0 * sum_x * sum_x, 0), 0) * sum_x) / n AS intercept
      FROM stats
    ),
    s_idx AS (
      SELECT ((month_idx - 1) % 12) + 1 AS cal_m,
             AVG(units) / NULLIF((SELECT AVG(units) FROM filtered), 0) AS s_index
      FROM filtered GROUP BY cal_m
    ),
    residuals AS (
      SELECT f.customer_id, f.month_idx, f.units AS actual,
             (r.slope * f.month_idx + r.intercept) * COALESCE(s.s_index, 1.0) AS forecast,
             f.units - ((r.slope * f.month_idx + r.intercept) * COALESCE(s.s_index, 1.0)) AS residual
      FROM filtered f
      JOIN reg r ON f.customer_id = r.customer_id
      LEFT JOIN s_idx s ON ((f.month_idx - 1) % 12) + 1 = s.cal_m
    ),
    customer_sigma AS (
      SELECT customer_id, AVG(residual) AS mean_res,
             SQRT(MAX(0.0, AVG(residual * residual) - AVG(residual) * AVG(residual))) AS std_res
      FROM residuals GROUP BY customer_id
    )
    SELECT c.name, res.month_idx, ROUND(res.actual, 1) AS actual_units,
           ROUND(res.forecast, 1) AS expected_units,
           ROUND((res.residual - cs.mean_res) / NULLIF(cs.std_res, 0), 2) AS z_score
    FROM residuals res
    JOIN customer_sigma cs ON res.customer_id = cs.customer_id
    JOIN customers c ON res.customer_id = c.customer_id
    WHERE cs.std_res > 0 AND ABS(res.residual - cs.mean_res) > 2.0 * cs.std_res
    ORDER BY ABS(z_score) DESC;
  `);

  const spikeByMonth = new Map();
  for (const a of anomalyRows) {
    if (!spikeByMonth.has(a.month_idx)) spikeByMonth.set(a.month_idx, a);
  }

  const forecastMap = {
    seasonal:   { val: nextPred.pred_seasonal, mape: mapeRow.mape_seasonal, label: "Seasonal + Trend Forecast" },
    moving_avg: { val: nextPred.pred_ma,       mape: mapeRow.mape_ma,       label: "3-Month Moving Avg Forecast" },
    linear:     { val: nextPred.pred_linear,   mape: mapeRow.mape_linear,   label: "Straight-Line Trend Forecast" }
  };

  const chosen = forecastMap[method];
  const latest = monthly[monthly.length - 1];
  const diffPct = (((chosen.val - latest.total_units) / latest.total_units) * 100).toFixed(1);

  document.getElementById("kpiForecastTitle").textContent = `Month ${nextM} Prediction`;
  document.getElementById("kpiForecast").textContent = `${fmt(chosen.val)} kWh`;
  document.getElementById("kpiForecastSub").textContent = `${diffPct >= 0 ? "+" : ""}${diffPct}% vs Month ${maxM}`;
  document.getElementById("kpiMape").textContent = `${chosen.mape ?? "--"}% error`;
  document.getElementById("kpiMapeSub").textContent = chosen.mape < 15
    ? "High confidence"
    : chosen.mape < 35 ? "Moderate confidence" : "Rough estimate (seasonal swings)";
  document.getElementById("kpiLatestTitle").textContent = `Month ${maxM} Actual Usage`;
  document.getElementById("kpiLatest").textContent = `${fmt(latest.total_units)} kWh`;
  document.getElementById("kpiMoM").textContent = latest.mom_pct !== null
    ? `${latest.mom_pct >= 0 ? "+" : ""}${latest.mom_pct}% vs Month ${maxM - 1}`
    : "First month";

  document.getElementById("predMaVal").textContent = `${fmt(nextPred.pred_ma)} kWh`;
  document.getElementById("predLinVal").textContent = `${fmt(nextPred.pred_linear)} kWh`;
  document.getElementById("predSeaVal").textContent = `${fmt(nextPred.pred_seasonal)} kWh`;

  // 5. Line Chart with Red Spike Markers
  const labels = [...monthly.map(m => `M${m.month_idx}`), `M${nextM} (Pred)`];
  const actualSeries = [...monthly.map(m => m.total_units), null];
  const spikeSeries = [...monthly.map(m => spikeByMonth.has(m.month_idx) ? m.total_units : null), null];
  const forecastSeries = [...Array(monthly.length - 1).fill(null), latest.total_units, chosen.val];

  if (trendChart) trendChart.destroy();
  trendChart = new Chart(document.getElementById("trendChart").getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Actual Usage (kWh)",
          data: actualSeries,
          borderColor: "#38bdf8",
          backgroundColor: "rgba(56, 189, 248, 0.14)",
          tension: 0.3,
          fill: true,
          borderWidth: 2.5,
          pointRadius: 3.5
        },
        {
          label: "Unusual Spike (> 2σ)",
          data: spikeSeries,
          borderColor: "#f87171",
          backgroundColor: "#f87171",
          showLine: false,
          pointRadius: 8,
          pointHoverRadius: 10,
          pointStyle: "triangle"
        },
        {
          label: chosen.label,
          data: forecastSeries,
          borderColor: "#f59e0b",
          borderDash: [6, 6],
          tension: 0.2,
          borderWidth: 2.5,
          pointRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: "#e2e8f0" } },
        tooltip: {
          callbacks: {
            afterLabel: ctx => {
              if (ctx.datasetIndex === 1) {
                const mIdx = monthly[ctx.dataIndex]?.month_idx;
                const sp = spikeByMonth.get(mIdx);
                if (sp) return `⚠ ${sp.name}: ${fmt(sp.actual_units)} kWh vs normal ~${fmt(sp.expected_units)} kWh`;
              }
              return "";
            }
          }
        }
      },
      scales: {
        x: { ticks: { color: "#94a3b8" }, grid: { color: "#334155" } },
        y: { ticks: { color: "#94a3b8" }, grid: { color: "#334155" } }
      }
    }
  });

  // 6. Donut Chart
  const splitRows = queryRows(`
    SELECT c.type, ROUND(SUM(m.units), 2) AS total_units
    FROM customers c
    JOIN monthly_usage m ON c.customer_id = m.customer_id
    ${whereClause}
    GROUP BY c.type;
  `);

  if (splitChart) splitChart.destroy();
  splitChart = new Chart(document.getElementById("splitChart").getContext("2d"), {
    type: "doughnut",
    data: {
      labels: splitRows.map(r => r.type.toUpperCase()),
      datasets: [{
        data: splitRows.map(r => r.total_units),
        backgroundColor: ["#38bdf8", "#f59e0b"],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { color: "#e2e8f0" } } }
    }
  });

  // 7. Top Consumers
  const topRows = queryRows(`
    SELECT customer_id, name, type, area, total_units, consumption_rank
    FROM (
      SELECT c.customer_id, c.name, c.type, c.area,
             ROUND(SUM(m.units), 2) AS total_units,
             RANK() OVER (ORDER BY SUM(m.units) DESC) AS consumption_rank
      FROM customers c
      JOIN monthly_usage m ON c.customer_id = m.customer_id
      ${whereClause}
      GROUP BY c.customer_id, c.name, c.type, c.area
    )
    WHERE consumption_rank <= 5;
  `);

  document.getElementById("topConsumersBody").innerHTML = topRows.map(r => `
    <tr>
      <td>#${r.consumption_rank}</td>
      <td>${r.name}</td>
      <td>${r.type}</td>
      <td>${r.area}</td>
      <td>${fmt(r.total_units)}</td>
    </tr>
  `).join("");

  // 8. Anomaly Table
  document.getElementById("kpiAnomalies").textContent = anomalyRows.length;
  document.getElementById("anomaliesBody").innerHTML = anomalyRows.length
    ? anomalyRows.slice(0, 5).map(r => `
        <tr>
          <td>${r.name}</td>
          <td>M${r.month_idx}</td>
          <td>${fmt(r.actual_units)}</td>
          <td>${fmt(r.expected_units)}</td>
          <td class="badge-warn">${r.z_score > 2.8 ? "High Spike" : "Unusual"} (${r.z_score}&sigma;)</td>
        </tr>
      `).join("")
    : `<tr><td colspan="5">No unusual spikes detected for this selection.</td></tr>`;

  // 9. Plain-English Summary
  let subject = "Across the selected grid";
  if (custId !== "ALL") {
    const cInfo = queryRows(`SELECT name, type, area FROM customers WHERE customer_id = ${parseInt(custId, 10)};`)[0];
    if (cInfo) subject = `${cInfo.name} (#${custId}, ${cInfo.type} in ${cInfo.area})`;
  }
  const direction = diffPct >= 0 ? `about ${diffPct}% higher` : `about ${Math.abs(diffPct)}% lower`;
  const spikeMsg = anomalyRows.length
    ? ` Heads up: ${anomalyRows.length} unusual spike(s) detected and marked in red on the chart (largest in Month ${anomalyRows[0].month_idx}: ${fmt(anomalyRows[0].actual_units)} kWh vs. normal ~${fmt(anomalyRows[0].expected_units)} kWh).`
    : " Usage looks steady with no unusual spikes.";

  document.getElementById("plainEnglishText").textContent =
    `${subject} used ${fmt(latest.total_units)} kWh in Month ${maxM}. Next month (M${nextM}) is expected to be around ${fmt(chosen.val)} kWh (${direction}).${spikeMsg}`;
}

// --- Live 15-Minute Simulator (Keeps Existing 200 Customers!) ---
function startSimulator() {
  stopSimulator();
  db.run("DELETE FROM monthly_usage WHERE customer_id = 201;");
  db.run("INSERT OR REPLACE INTO customers VALUES (201, 'Live Smart Meter #201', 'residential', 'Howrah');");
  populateFilterDropdowns();
  document.getElementById("customerFilter").value = "201";

  let simStep = 0;
  let currentMonth = 1;
  let monthAccum = 0;
  const seasonMult = [0.85, 0.88, 1.0, 1.25, 1.45, 1.42, 1.28, 1.15];

  document.getElementById("simBanner").classList.remove("hidden");
  document.getElementById("toggleSimBtn").textContent = "Stop Live Simulator";

  showInsufficientScreen(
    "Live meter #201 started with 0 months. Collecting 15-minute readings... (All 200 existing customers are still saved!)",
    true,
    0,
    "0 / 4 months collected"
  );

  simTimer = setInterval(async () => {
    simStep++;
    const packetKwh = Number((0.45 * seasonMult[(currentMonth - 1) % seasonMult.length] + Math.random() * 0.25).toFixed(2));
    monthAccum += packetKwh;

    const tickInMonth = ((simStep - 1) % 4) + 1;
    const simTime = `${String((tickInMonth - 1) * 6).padStart(2, "0")}:${String((simStep % 4) * 15).padStart(2, "0")}`;
    document.getElementById("simStats").textContent = `Month ${currentMonth} • Packet ${tickInMonth}/4`;
    document.getElementById("simLog").textContent =
      `[${simTime}] Meter #201 sent +${packetKwh} kWh → Month ${currentMonth} running total: ${monthAccum.toFixed(1)} kWh`;

    if (tickInMonth === 4) {
      const monthlyKwh = Number((monthAccum * 120).toFixed(1));
      db.run("INSERT OR REPLACE INTO monthly_usage VALUES (201, ?, ?);", [currentMonth, monthlyKwh]);
      await saveDbToLaptopStorage();

      if (currentMonth < 4 && document.getElementById("customerFilter").value === "201") {
        const pct = Math.round((currentMonth / 4) * 100);
        showInsufficientScreen(
          `Live meter #201 has ${currentMonth} of 4 required months. Charts will unlock automatically at Month 4.`,
          true,
          pct,
          `Collected ${currentMonth} / 4 months (${monthlyKwh} kWh in Month ${currentMonth})`
        );
      } else {
        onDatabaseLoaded("Saved Laptop Storage + Live Meter #201");
      }

      currentMonth++;
      monthAccum = 0;
      if (currentMonth > 12) stopSimulator();
    }
  }, 650);
}

function stopSimulator() {
  if (simTimer) {
    clearInterval(simTimer);
    simTimer = null;
  }
  document.getElementById("toggleSimBtn").textContent = "Simulate 15-Min Live Meter";
  document.getElementById("simBanner").classList.add("hidden");
}

// --- Add Single-Person CSV Alongside Existing Customers ---
async function appendSingleCustomerCsv(name, type, area, csvText) {
  const lines = csvText.trim().split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) {
    showInsufficientScreen("Your CSV has no data rows.");
    return;
  }

  const headers = lines[0].split(",").map(h => h.trim().toLowerCase());
  const mIdx = headers.indexOf("month_idx");
  const uIdx = headers.indexOf("units");
  if (mIdx === -1 || uIdx === -1) {
    showInsufficientScreen("CSV must contain 'month_idx' and 'units' columns.");
    return;
  }

  const maxRow = queryRows("SELECT COALESCE(MAX(customer_id), 201) AS max_id FROM customers WHERE customer_id >= 201;")[0];
  const newCid = Math.max(202, (maxRow?.max_id || 201) + 1);

  db.run("INSERT INTO customers (customer_id, name, type, area) VALUES (?, ?, ?, ?);", [newCid, name, type, area]);
  const stmt = db.prepare("INSERT OR REPLACE INTO monthly_usage (customer_id, month_idx, units) VALUES (?, ?, ?);");
  let rowCount = 0;

  db.run("BEGIN TRANSACTION;");
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map(s => s.trim());
    const m = parseInt(cols[mIdx], 10);
    const u = parseFloat(cols[uIdx]);
    if (!Number.isNaN(m) && !Number.isNaN(u)) {
      stmt.run([newCid, m, u]);
      rowCount++;
    }
  }
  db.run("COMMIT;");
  stmt.free();

  await saveDbToLaptopStorage();
  populateFilterDropdowns();
  document.getElementById("customerFilter").value = String(newCid);
  document.getElementById("customerSearchInput").value = name;
  document.getElementById("addMeterPanel").classList.add("hidden");

  if (rowCount < 4) {
    showInsufficientScreen(`Saved ${name} (#${newCid}), but only ${rowCount} month(s) were uploaded. At least 4 months are needed for forecasting.`);
  } else {
    onDatabaseLoaded(`Saved Laptop Storage (Added #${newCid} ${name})`);
  }
}

// --- Event Wiring ---
function wireEvents() {
  document.getElementById("methodSelect").addEventListener("change", refreshDashboard);
  document.getElementById("areaFilter").addEventListener("change", refreshDashboard);
  document.getElementById("typeFilter").addEventListener("change", refreshDashboard);
  document.getElementById("customerFilter").addEventListener("change", e => {
    document.getElementById("customerSearchInput").value = e.target.value === "ALL" ? "" : e.target.value;
    refreshDashboard();
  });

  document.getElementById("findIdBtn").addEventListener("click", () => {
    const q = document.getElementById("customerSearchInput").value.trim().toLowerCase();
    if (!q) return;
    const match = queryRows(`
      SELECT customer_id FROM customers
      WHERE CAST(customer_id AS TEXT) = '${escapeSql(q)}'
         OR LOWER(name) LIKE '%${escapeSql(q)}%'
      ORDER BY customer_id LIMIT 1;
    `)[0];

    if (!match) {
      alert(`No customer found matching "${q}".`);
      return;
    }
    document.getElementById("areaFilter").value = "ALL";
    document.getElementById("typeFilter").value = "ALL";
    document.getElementById("customerFilter").value = String(match.customer_id);
    refreshDashboard();
  });

  const showAll = () => {
    document.getElementById("customerSearchInput").value = "";
    document.getElementById("customerFilter").value = "ALL";
    document.getElementById("areaFilter").value = "ALL";
    document.getElementById("typeFilter").value = "ALL";
    refreshDashboard();
  };
  document.getElementById("allCustBtn").addEventListener("click", showAll);
  document.getElementById("viewAllFromInsufficientBtn").addEventListener("click", showAll);

  document.getElementById("toggleAddFormBtn").addEventListener("click", () => {
    document.getElementById("addMeterPanel").classList.toggle("hidden");
  });
  document.getElementById("closeAddFormBtn").addEventListener("click", () => {
    document.getElementById("addMeterPanel").classList.add("hidden");
  });

  document.getElementById("addCustomerForm").addEventListener("submit", async e => {
    e.preventDefault();
    const file = document.getElementById("fileInput").files[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".csv")) {
      const name = document.getElementById("newName").value.trim();
      const type = document.getElementById("newType").value;
      const area = document.getElementById("newArea").value.trim();
      await appendSingleCustomerCsv(name, type, area, await file.text());
    } else if (lower.endsWith(".db") || lower.endsWith(".sqlite")) {
      stopSimulator();
      const buf = await file.arrayBuffer();
      db.close();
      db = new SQL.Database(new Uint8Array(buf));
      await saveDbToLaptopStorage();
      document.getElementById("addMeterPanel").classList.add("hidden");
      onDatabaseLoaded(`Loaded DB (${file.name})`);
    } else {
      showInsufficientScreen("Only .csv or .db / .sqlite files are accepted.");
    }
  });

  document.getElementById("toggleSimBtn").addEventListener("click", () => {
    if (simTimer) stopSimulator();
    else startSimulator();
  });

  // Single-person Sample CSV
  document.getElementById("downloadSampleBtn").addEventListener("click", () => {
    const sample = [
      "month_idx,units",
      "1,245.5", "2,260.0", "3,290.2", "4,355.8",
      "5,410.4", "6,402.1", "7,365.0", "8,330.5",
      "9,308.0", "10,285.4", "11,252.0", "12,240.8"
    ].join("\n");
    const blob = new Blob([sample], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "my_meter_sample.csv";
    a.click();
  });

  // Save .db file directly to laptop
  document.getElementById("saveDbBtn").addEventListener("click", () => {
    const blob = new Blob([db.export()], { type: "application/x-sqlite3" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "electricity.db";
    a.click();
  });

  // Admin Lock / PIN Permission
  document.getElementById("adminToggleBtn").addEventListener("click", async () => {
    if (isAdminUnlocked) return;
    const pin = prompt("Enter Admin PIN to unlock delete/reset controls:");
    if (pin === null) return;
    if ((await sha256(pin)) === ADMIN_PIN_HASH) {
      isAdminUnlocked = true;
      document.getElementById("adminBar").classList.remove("hidden");
      document.getElementById("adminToggleBtn").textContent = "Admin Unlocked";
    } else {
      alert("Incorrect Admin PIN.");
    }
  });

  document.getElementById("lockAdminBtn").addEventListener("click", () => {
    isAdminUnlocked = false;
    document.getElementById("adminBar").classList.add("hidden");
    document.getElementById("adminToggleBtn").textContent = "Admin Lock";
  });

  document.getElementById("deleteCustBtn").addEventListener("click", async () => {
    if (!isAdminUnlocked) return;
    const cid = document.getElementById("customerFilter").value;
    if (cid === "ALL") return alert("Select a specific customer first before deleting.");
    if (!confirm(`Delete Customer #${cid} permanently?`)) return;
    db.run(`DELETE FROM monthly_usage WHERE customer_id = ${parseInt(cid, 10)};`);
    db.run(`DELETE FROM customers WHERE customer_id = ${parseInt(cid, 10)};`);
    await saveDbToLaptopStorage();
    document.getElementById("customerFilter").value = "ALL";
    onDatabaseLoaded("Saved Laptop Storage (Customer Deleted)");
  });

  document.getElementById("resetDbBtn").addEventListener("click", async () => {
    if (!isAdminUnlocked) return;
    if (!confirm("Reset to the original 200-customer database?")) return;
    await loadDefaultDb();
  });
}
init();
