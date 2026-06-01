// ─── Config ────────────────────────────────────────────────────────────────
const STARTING_CASH = 10000;
const STORAGE_KEY   = "stockschool_portfolio";

const WATCHLISTS = {
  stocks: ["AAPL","MSFT","GOOGL","TSLA","NVDA","AMZN","AMD","META","SPY"],
  gold:   ["GLD","IAU","GOLD","NEM"],
  crypto: ["BTC-USD","ETH-USD","SOL-USD","DOGE-USD","XRP-USD","ADA-USD","AVAX-USD"],
};

// ─── State ──────────────────────────────────────────────────────────────────
let portfolio   = loadPortfolio();
let currentTab  = "stocks";
let selectedTicker = null;
let priceChart  = null;
let priceCache  = {};  // ticker → { price, change, history }

// ─── Portfolio persistence ──────────────────────────────────────────────────
function loadPortfolio() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved);
  } catch(e) {}
  return { cash: STARTING_CASH, holdings: {}, trades: [] };
}

function savePortfolio() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(portfolio));
}

// ─── Price fetching (Yahoo Finance via allorigins proxy) ────────────────────
async function fetchPrice(ticker) {
  if (priceCache[ticker] && (Date.now() - priceCache[ticker].ts) < 60000) {
    return priceCache[ticker];
  }
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=3mo`;
    const proxy = `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`;
    const res  = await fetch(proxy);
    const json = await res.json();
    const data = JSON.parse(json.contents);
    const result = data.chart.result[0];
    const closes = result.indicators.quote[0].close.filter(v => v !== null);
    const price  = closes[closes.length - 1];
    const prev   = closes[closes.length - 2];
    const change = ((price - prev) / prev * 100).toFixed(2);
    const cached = { price, change, history: closes, ts: Date.now() };
    priceCache[ticker] = cached;
    return cached;
  } catch(e) {
    return null;
  }
}

// ─── Indicators ─────────────────────────────────────────────────────────────
function computeSMA(arr, window) {
  return arr.map((_, i) => {
    if (i < window - 1) return null;
    const slice = arr.slice(i - window + 1, i + 1);
    return slice.reduce((a, b) => a + b, 0) / window;
  });
}

function computeRSI(arr, period = 14) {
  const rsi = new Array(arr.length).fill(null);
  for (let i = period; i < arr.length; i++) {
    let gains = 0, losses = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = arr[j] - arr[j - 1];
      if (diff > 0) gains += diff; else losses -= diff;
    }
    const avgGain = gains / period;
    const avgLoss = losses / period;
    if (avgLoss === 0) { rsi[i] = 100; continue; }
    const rs = avgGain / avgLoss;
    rsi[i] = 100 - (100 / (1 + rs));
  }
  return rsi;
}

function getSignal(history) {
  const sma10 = computeSMA(history, 10);
  const sma30 = computeSMA(history, 30);
  const rsi   = computeRSI(history, 14);
  const n     = history.length - 1;

  const latestRSI   = rsi[n];
  const latestS10   = sma10[n];
  const latestS30   = sma30[n];
  const prevS10     = sma10[n - 1];
  const prevS30     = sma30[n - 1];

  let signal = "HOLD", reason = "No clear signal right now. Watch and wait.";

  if (prevS10 !== null && prevS30 !== null) {
    if (prevS10 <= prevS30 && latestS10 > latestS30) {
      signal = "BUY";
      reason = "Golden Cross: Short moving average crossed above long — bullish momentum.";
    } else if (prevS10 >= prevS30 && latestS10 < latestS30) {
      signal = "SELL";
      reason = "Death Cross: Short moving average crossed below long — bearish momentum.";
    }
  }
  if (signal === "HOLD" && latestRSI !== null) {
    if (latestRSI < 30) {
      signal = "BUY";
      reason = `RSI is ${latestRSI.toFixed(1)} — oversold. Stock may be undervalued.`;
    } else if (latestRSI > 70) {
      signal = "SELL";
      reason = `RSI is ${latestRSI.toFixed(1)} — overbought. Stock may be overvalued.`;
    }
  }

  return { signal, reason, rsi: latestRSI, sma10: latestS10, sma30: latestS30 };
}

// ─── Ticker Grid ─────────────────────────────────────────────────────────────
async function renderTickerGrid() {
  const grid    = document.getElementById("ticker-grid");
  const tickers = WATCHLISTS[currentTab];
  grid.innerHTML = tickers.map(t => `
    <div class="ticker-card" id="card-${t.replace(/[^a-zA-Z0-9]/g,'-')}" onclick="selectTicker('${t}')">
      <div class="tc-symbol">${t}</div>
      <div class="tc-price tc-loading" id="price-${t.replace(/[^a-zA-Z0-9]/g,'-')}">Loading...</div>
      <div class="tc-change" id="change-${t.replace(/[^a-zA-Z0-9]/g,'-')}"></div>
    </div>`).join("");

  for (const ticker of tickers) {
    const id  = ticker.replace(/[^a-zA-Z0-9]/g, '-');
    const data = await fetchPrice(ticker);
    const priceEl  = document.getElementById(`price-${id}`);
    const changeEl = document.getElementById(`change-${id}`);
    if (data) {
      priceEl.textContent  = `$${data.price.toFixed(2)}`;
      priceEl.classList.remove("tc-loading");
      const up = parseFloat(data.change) >= 0;
      changeEl.textContent  = `${up ? "▲" : "▼"} ${Math.abs(data.change)}%`;
      changeEl.className    = `tc-change ${up ? "up" : "down"}`;
    } else {
      priceEl.textContent = "Unavailable";
    }
  }
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
  event.target.classList.add("active");
  closeTradePanel();
  renderTickerGrid();
}

// ─── Trade Panel ─────────────────────────────────────────────────────────────
async function selectTicker(ticker) {
  selectedTicker = ticker;
  document.querySelectorAll(".ticker-card").forEach(c => c.classList.remove("selected"));
  const id = ticker.replace(/[^a-zA-Z0-9]/g, '-');
  const card = document.getElementById(`card-${id}`);
  if (card) card.classList.add("selected");

  const panel = document.getElementById("trade-panel");
  panel.style.display = "block";
  document.getElementById("tp-name").textContent  = ticker;
  document.getElementById("tp-price").textContent = "Loading...";
  document.getElementById("tp-rsi").textContent   = "—";
  document.getElementById("tp-sma10").textContent = "—";
  document.getElementById("tp-sma30").textContent = "—";
  document.getElementById("tp-signal").textContent = "—";
  document.getElementById("tp-reason").textContent = "—";
  document.getElementById("trade-msg").textContent = "";

  const data = await fetchPrice(ticker);
  if (!data) {
    document.getElementById("tp-price").textContent = "Price unavailable";
    return;
  }

  document.getElementById("tp-price").textContent = `$${data.price.toFixed(4)}`;

  const sig = getSignal(data.history);
  document.getElementById("tp-rsi").textContent   = sig.rsi   ? sig.rsi.toFixed(1)   : "—";
  document.getElementById("tp-sma10").textContent = sig.sma10 ? sig.sma10.toFixed(2) : "—";
  document.getElementById("tp-sma30").textContent = sig.sma30 ? sig.sma30.toFixed(2) : "—";

  const sigEl = document.getElementById("tp-signal");
  sigEl.textContent  = sig.signal;
  sigEl.className    = `ind-value signal-${sig.signal.toLowerCase()}`;
  document.getElementById("tp-reason").textContent = sig.reason;

  const rsiEl = document.getElementById("tp-rsi");
  if (sig.rsi < 30)       rsiEl.className = "ind-value signal-buy";
  else if (sig.rsi > 70)  rsiEl.className = "ind-value signal-sell";
  else                    rsiEl.className = "ind-value";

  const rsiHint = document.getElementById("tp-rsi-hint");
  if (sig.rsi < 30)      rsiHint.textContent = "Oversold — possible buy zone";
  else if (sig.rsi > 70) rsiHint.textContent = "Overbought — possible sell zone";
  else                   rsiHint.textContent = "Neutral";

  renderChart(data.history, sig);
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function closeTradePanel() {
  document.getElementById("trade-panel").style.display = "none";
  selectedTicker = null;
  if (priceChart) { priceChart.destroy(); priceChart = null; }
}

// ─── Chart ───────────────────────────────────────────────────────────────────
function renderChart(history, sig) {
  if (priceChart) priceChart.destroy();
  const labels  = history.map((_, i) => i);
  const sma10   = computeSMA(history, 10);
  const sma30   = computeSMA(history, 30);
  const ctx     = document.getElementById("price-chart").getContext("2d");

  priceChart = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Price",
          data: history,
          borderColor: "#58a6ff",
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.3,
          fill: false,
        },
        {
          label: "SMA 10",
          data: sma10,
          borderColor: "#f0883e",
          borderWidth: 1.5,
          pointRadius: 0,
          borderDash: [4, 4],
          fill: false,
        },
        {
          label: "SMA 30",
          data: sma30,
          borderColor: "#bc8cff",
          borderWidth: 1.5,
          pointRadius: 0,
          borderDash: [4, 4],
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { labels: { color: "#8b949e", font: { size: 11 } } },
        tooltip: { mode: "index", intersect: false },
      },
      scales: {
        x: { display: false },
        y: {
          ticks: { color: "#8b949e", font: { size: 11 } },
          grid:  { color: "#21262d" },
        },
      },
    },
  });
}

// ─── Trade execution ──────────────────────────────────────────────────────────
async function executeTrade(action) {
  const msgEl = document.getElementById("trade-msg");
  if (!selectedTicker) return;

  const data = await fetchPrice(selectedTicker);
  if (!data) { showMsg("Could not fetch price. Try again.", "error"); return; }

  const price  = data.price;
  const amount = parseFloat(document.getElementById("trade-amount").value);

  if (isNaN(amount) || amount <= 0) { showMsg("Enter a valid amount.", "error"); return; }

  if (action === "BUY") {
    if (amount > portfolio.cash) {
      showMsg(`Not enough cash. You have $${portfolio.cash.toFixed(2)}.`, "error"); return;
    }
    const units = amount / price;
    portfolio.cash -= amount;
    if (portfolio.holdings[selectedTicker]) {
      const h = portfolio.holdings[selectedTicker];
      const newUnits = h.units + units;
      h.avgCost = (h.units * h.avgCost + amount) / newUnits;
      h.units   = newUnits;
    } else {
      portfolio.holdings[selectedTicker] = { units, avgCost: price };
    }
    portfolio.trades.unshift({
      time: new Date().toLocaleString(), action: "BUY",
      ticker: selectedTicker, units: units.toFixed(6), price: price.toFixed(4), total: amount.toFixed(2)
    });
    showMsg(`✅ Bought ${units.toFixed(6)} units of ${selectedTicker} @ $${price.toFixed(4)}`, "success");

  } else if (action === "SELL") {
    const h = portfolio.holdings[selectedTicker];
    if (!h || h.units <= 0) { showMsg(`You don't own any ${selectedTicker}.`, "error"); return; }
    const units  = Math.min(amount / price, h.units);
    const total  = units * price;
    const profit = (price - h.avgCost) * units;
    portfolio.cash += total;
    h.units -= units;
    if (h.units < 0.000001) delete portfolio.holdings[selectedTicker];
    portfolio.trades.unshift({
      time: new Date().toLocaleString(), action: "SELL",
      ticker: selectedTicker, units: units.toFixed(6), price: price.toFixed(4), total: total.toFixed(2)
    });
    const pnlStr = profit >= 0 ? `+$${profit.toFixed(2)}` : `-$${Math.abs(profit).toFixed(2)}`;
    showMsg(`✅ Sold ${units.toFixed(6)} units of ${selectedTicker} @ $${price.toFixed(4)} (P&L ${pnlStr})`, "success");
  }

  savePortfolio();
  updateStats();
  renderPortfolio();
  renderTradeLog();
  document.getElementById("tp-price").textContent = `$${price.toFixed(4)}`;
}

function showMsg(text, type) {
  const el = document.getElementById("trade-msg");
  el.textContent  = text;
  el.className    = `trade-msg msg-${type}`;
  setTimeout(() => { el.textContent = ""; }, 5000);
}

// ─── Stats bar ────────────────────────────────────────────────────────────────
async function updateStats() {
  let totalValue = portfolio.cash;
  for (const [ticker, h] of Object.entries(portfolio.holdings)) {
    const data = await fetchPrice(ticker);
    if (data) totalValue += h.units * data.price;
    else      totalValue += h.units * h.avgCost;
  }
  const pnl    = totalValue - STARTING_CASH;
  const pnlStr = (pnl >= 0 ? "+" : "") + "$" + Math.abs(pnl).toFixed(2);

  document.getElementById("nav-cash").textContent   = `$${portfolio.cash.toFixed(2)}`;
  document.getElementById("stat-cash").textContent  = `$${portfolio.cash.toFixed(2)}`;
  document.getElementById("stat-total").textContent = `$${totalValue.toFixed(2)}`;
  document.getElementById("stat-pnl").textContent   = pnlStr;
  document.getElementById("stat-pnl").style.color   = pnl >= 0 ? "#3fb950" : "#f85149";
  document.getElementById("stat-trades").textContent = portfolio.trades.length;
}

// ─── Portfolio table ──────────────────────────────────────────────────────────
async function renderPortfolio() {
  const tbody = document.getElementById("portfolio-body");
  const holdings = Object.entries(portfolio.holdings);
  if (holdings.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-msg">No positions yet. Start trading above!</td></tr>`;
    return;
  }
  let rows = "";
  for (const [ticker, h] of holdings) {
    const data  = await fetchPrice(ticker);
    const price = data ? data.price : h.avgCost;
    const val   = h.units * price;
    const pnl   = (price - h.avgCost) * h.units;
    const pnlClass = pnl >= 0 ? "pnl-pos" : "pnl-neg";
    const pnlStr   = (pnl >= 0 ? "+" : "-") + "$" + Math.abs(pnl).toFixed(2);
    rows += `<tr>
      <td><strong>${ticker}</strong></td>
      <td>${h.units.toFixed(6)}</td>
      <td>$${h.avgCost.toFixed(4)}</td>
      <td>$${price.toFixed(4)}</td>
      <td>$${val.toFixed(2)}</td>
      <td class="${pnlClass}">${pnlStr}</td>
      <td><button class="sell-row-btn" onclick="quickSell('${ticker}')">Sell All</button></td>
    </tr>`;
  }
  tbody.innerHTML = rows;
}

async function quickSell(ticker) {
  const h = portfolio.holdings[ticker];
  if (!h) return;
  const data = await fetchPrice(ticker);
  if (!data) { alert("Could not fetch price."); return; }
  const price  = data.price;
  const total  = h.units * price;
  const profit = (price - h.avgCost) * h.units;
  portfolio.cash += total;
  portfolio.trades.unshift({
    time: new Date().toLocaleString(), action: "SELL",
    ticker, units: h.units.toFixed(6), price: price.toFixed(4), total: total.toFixed(2)
  });
  delete portfolio.holdings[ticker];
  savePortfolio();
  updateStats();
  renderPortfolio();
  renderTradeLog();
}

// ─── Trade log ────────────────────────────────────────────────────────────────
function renderTradeLog() {
  const tbody = document.getElementById("log-body");
  if (portfolio.trades.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-msg">No trades yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = portfolio.trades.slice(0, 50).map(t => `
    <tr>
      <td>${t.time}</td>
      <td style="color:${t.action==='BUY'?'#3fb950':'#f85149'};font-weight:700">${t.action}</td>
      <td>${t.ticker}</td>
      <td>${t.units}</td>
      <td>$${t.price}</td>
      <td>$${t.total}</td>
    </tr>`).join("");
}

// ─── Reset ────────────────────────────────────────────────────────────────────
function resetPortfolio() {
  if (!confirm("Reset your portfolio back to $10,000? All trades will be lost.")) return;
  portfolio = { cash: STARTING_CASH, holdings: {}, trades: [] };
  savePortfolio();
  updateStats();
  renderPortfolio();
  renderTradeLog();
  closeTradePanel();
  alert("Portfolio reset to $10,000!");
}

// ─── Init ─────────────────────────────────────────────────────────────────────
(async function init() {
  await renderTickerGrid();
  await updateStats();
  await renderPortfolio();
  renderTradeLog();
})();
