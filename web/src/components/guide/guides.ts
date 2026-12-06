/**
 * Step-by-step walkthroughs for FinTrack's more complex screens.
 *
 * A step's `target` finds the element to spotlight:
 *   - "text=Some label"  -> the first visible element whose own text starts with that label
 *   - any other string   -> a CSS selector
 * `card: true` highlights the whole panel around the match instead of just the label.
 * A step without a target (or whose target is not on screen) is shown as a centred card.
 */
export type GuideStep = {
  title: string;
  body: string;
  target?: string;
  card?: boolean;
  /** Short "try it" instruction shown with a pointer, e.g. "Click Load more". */
  action?: string;
};

export type Guide = { id: string; title: string; purpose: string; steps: GuideStep[] };

export const GUIDES: Record<string, Guide> = {
  "/dashboard": {
    id: "dashboard",
    title: "Your dashboard",
    purpose: "A one-screen summary of the Bitcoin price, the live filtered news feed and what the model predicts will happen next.",
    steps: [
      { target: "text=Bitcoin Price (24h)", card: true, title: "Live BTC price", body: "The chart is the real Binance BTC/USDT price. Switch the range with the buttons on the right of the chart." },
      { target: "text=XGBoost ML Price Direction", card: true, title: "Model outlook and open predictions", body: "Each new article is scored by FinBERT (tone) and an XGBoost model (direction and impact over the next 3 hours). Predictions whose 3-hour window is still running are 'Pending'; afterwards FinTrack checks them against the real price on the Model Track Record page." },
      { target: "text=Live News Feed", card: true, title: "Filtered news", body: "Only Bitcoin, crypto and macro news that can move BTC is kept. Open an article to see why it was kept and which past headline it resembles.", action: "Click any headline to open its analysis" },
    ],
  },
  "/dashboard/alerts": {
    id: "alerts",
    title: "Predictions & Alerts",
    purpose: "Decide which predictions should alert you, how (push, e-mail, WhatsApp) and when, and review every alert you received.",
    steps: [
      { target: "text=Configure Alerts", title: "1. Configure your alerts", body: "Opens the settings drawer: impact level, minimum model confidence, topics, delivery channels, batching and quiet hours. Nothing is saved until you press Save.", action: "Click Configure Alerts" },
      { target: "text=Price Movement Prediction", card: true, title: "2. What the model expects", body: "The model's predicted BTC move for recent news compared with what really happened. Use the toggles to change the period." },
      { target: "text=Impact by Category", card: true, title: "3. Impact by category", body: "Bars show each news category's share of recent articles. The figure is the average predicted 3-hour move and the arrows count up versus down predictions." },
      { target: "text=Prioritized Market Alerts", card: true, title: "4. Your alert inbox", body: "High-impact news alerts you immediately; medium and low impact are batched into a digest. Use the filter buttons to show one kind only." },
      { target: "text=Restore Dismissed", title: "5. Keep the inbox tidy", body: "Dismiss removes a single alert; Mark All Read (shown while you have unread alerts) clears the unread dots; Restore Dismissed brings every dismissed alert back." },
      { target: "text=View Details", title: "6. See why an alert fired", body: "Shows the headline, sentiment, predicted move, confidence and the most similar past event with how BTC really moved after it.", action: "Click View Details on any alert" },
      { target: "[data-tour=alerts-load-more]", title: "7. Load more news", body: "The inbox shows 10 alerts at a time. Load more fetches the next page from the server without reloading the page.", action: "Click Load more news" },
    ],
  },
  "/dashboard/settings": {
    id: "settings",
    title: "Settings",
    purpose: "Manage your profile, password, two-factor login, sessions and how FinTrack notifies you.",
    steps: [
      { target: "text=Notifications", title: "Notifications tab", body: "Choose how FinTrack reaches you: browser push, e-mail, WhatsApp, weekly report, news digest and price alerts. Every switch saves immediately — you will see 'Saved' under the list.", action: "Open the Notifications tab" },
      { target: "text=Security", title: "Security tab", body: "Change your password, turn on two-factor login (a one-time code sent to your e-mail at sign-in) and see every device signed in to your account — revoke any you do not recognise." },
      { target: "text=Activity Log", title: "Activity log", body: "A record of your sign-ins and important account changes." },
    ],
  },
  "/dashboard/trade": {
    id: "trade",
    title: "Bitcoin trading",
    purpose: "Two ways to trade real Bitcoin: swap from your own wallet through THORChain, or place orders on your Binance account.",
    steps: [
      { target: "text=Trade Bitcoin from your wallet", card: true, title: "Wallet swaps (THORChain)", body: "THORChain is a decentralised exchange that swaps native BTC and ETH between your own wallets. FinTrack never holds your coins or keys — your wallet signs every transaction." },
      { target: "text=How a swap works", card: true, title: "How a swap works", body: "1) Get a live quote  2) connect a wallet (UniSat for BTC, MetaMask for ETH)  3) review the minimum you will receive  4) sign in your wallet  5) track the swap until the coins arrive." },
      { target: "text=Trade BTC on your Binance account", card: true, title: "Exchange trading (Binance)", body: "Connect a Binance Testnet key to practise with demo funds, or a live key if the operator has enabled live trading." },
    ],
  },
  "/dashboard/bitcoin-quote": {
    id: "bitcoin-quote",
    title: "Bitcoin swap quote",
    purpose: "Get a live, no-obligation price from THORChain and then execute the swap from your own wallet.",
    steps: [
      { target: "input[placeholder='0.1']", title: "1. Amount and receive address", body: "Enter how much to swap and the address that should receive the coins. THORChain rejects amounts below its current minimum (it covers network fees and a possible refund)." },
      { target: "text=Quote preview", card: true, title: "2. Read the quote", body: "Shows expected output, the guaranteed minimum (slippage limit), fees and estimated time. Quotes expire after a few minutes — request a new one if it does." },
      { target: "text=Bitcoin wallet", card: true, title: "3. Connect your wallet", body: "Connect UniSat (BTC) or MetaMask (ETH). FinTrack only reads your address; the wallet asks you to approve the transaction." },
      { target: "text=Swap tracking", card: true, title: "4. Track the swap", body: "Paste or keep the transaction hash: FinTrack follows the deposit, THORChain's swap and the payout until it is complete or refunded." },
      { title: "Safety switches", body: "Real-money execution is off unless the server operator sets FINTRACK_ENABLE_MAINNET_BTC_TRADES / _ETH_TRADES and a maximum amount. If THORChain itself pauses a chain, quotes show a clear 'trading paused' message." },
    ],
  },
  "/dashboard/exchange": {
    id: "exchange",
    title: "Exchange account",
    purpose: "Place BTC orders on Binance from FinTrack using an API key — Testnet (demo money) or live.",
    steps: [
      { target: "text=Connect Binance", card: true, title: "1. Connect an API key", body: "Create an API key on testnet.binance.vision (demo) and paste the API key and secret. Keys are encrypted on the server and never shown again. Never enable withdrawal permission." },
      { target: "text=Place order", card: true, title: "2. Preview, then place", body: "Choose Buy/Sell, Market/Limit and the amount. Preview shows the exact order and fees before anything is sent; Confirm sends it to Binance." },
      { target: "text=Open orders", card: true, title: "3. Manage orders", body: "Open limit orders can be cancelled here. Filled orders move to Order history." },
    ],
  },
  "/dashboard/paper-trading": {
    id: "paper-trading",
    title: "Paper trading",
    purpose: "Practise trading at the real live BTC price with $10,000 of virtual money — no risk.",
    steps: [
      { target: "text=Cash", card: true, title: "Your virtual account", body: "Cash, BTC held and profit/loss are calculated at the live Binance price." },
      { target: "text=Manual trade", card: true, title: "Place a practice trade", body: "Pick Buy or Sell, enter a dollar amount (or use the $100–$2,500 quick buttons) and submit. A small fee is charged per trade, like a real exchange." },
      { target: "text=Trade history", card: true, title: "Review your trades", body: "Every practice trade with its price. Use Reset account to start again with $10,000." },
    ],
  },
  "/dashboard/watchlist": {
    id: "watchlist",
    title: "Watchlist & price targets",
    purpose: "Get alerted when BTC reaches a price, or when news mentions a keyword you care about.",
    steps: [
      { target: "input[placeholder='Target price, e.g. 100000']", title: "Price targets", body: "Enter a price and press Add. When BTC crosses it you get an alert and it moves to Triggered." },
      { target: "input[placeholder='e.g. BlackRock']", title: "Keywords", body: "Any new article mentioning a keyword always alerts you, even if its predicted impact is low." },
      { target: "text=Matching headlines", card: true, title: "Matches", body: "Headlines from the last 24 hours that contain your keywords." },
    ],
  },
  "/dashboard/track-record": {
    id: "track-record",
    title: "Model track record",
    purpose: "An honest check of the model: every prediction is compared with the real BTC price 3 hours later.",
    steps: [
      { target: "text=Daily accuracy", card: true, title: "Daily accuracy", body: "Share of resolved predictions that got the direction right, per day. Pending predictions are not counted until their 3-hour window closes." },
      { target: "text=Accuracy by model confidence", card: true, title: "Confidence vs accuracy", body: "If the model is well calibrated, higher confidence should mean higher accuracy." },
      { target: "text=Confusion matrix", card: true, title: "Confusion matrix", body: "Rows are what the model predicted, columns what really happened (Bullish / Neutral / Bearish)." },
    ],
  },
  "/dashboard/history": {
    id: "history",
    title: "Historical patterns",
    purpose: "Compare today's news with similar past events and how Bitcoin actually moved afterwards.",
    steps: [
      { target: "text=Major Historical Events", card: true, title: "Past events", body: "Real past headlines with the measured BTC move after them." },
      { target: "text=Similar Current Events", card: true, title: "Today's look-alikes", body: "Current articles matched to the most similar past headline, with the similarity score." },
    ],
  },
  "/dashboard/sentiment": {
    id: "sentiment",
    title: "Sentiment analysis",
    purpose: "How positive or negative the news has been, broken down by topic and source.",
    steps: [
      { target: "text=Overall Sentiment Distribution", card: true, title: "Overall mood", body: "Share of positive, neutral and negative headlines scored by FinBERT." },
      { target: "text=Topic Sentiment Scores", card: true, title: "By topic", body: "Average sentiment per topic (regulation, ETFs, macro …)." },
      { target: "text=Sentiment by News Source", card: true, title: "By source", body: "Whether some outlets are consistently more positive or negative." },
    ],
  },

  /* ---------------- Admin (one guide per tab) ---------------- */
  "/admin#overview": {
    id: "admin-overview",
    title: "Admin · Overview & Ingestion",
    purpose: "Monitor and control where news comes from.",
    steps: [
      { target: "[data-admin-tab]", title: "Admin sections", body: "Each tab is one area of the system. Every tab has its own walkthrough — press 'How to use' again after switching." },
      { target: "text=News Ingestion Feeds", card: true, title: "News sources", body: "Pause or resume a feed, or add a new RSS source with a name and URL. The worker picks changes up on its next cycle." },
      { target: "text=Monitored keywords", title: "Monitored keywords", body: "Comma-separated words that always keep an article (relevance filter). Empty = keep all crypto/macro news." },
      { target: "text=Ingestion Pipeline Telemetry", card: true, title: "Pipeline health", body: "Database status, the scraper worker's state, how long the last run took and how many new articles it inserted." },
    ],
  },
  "/admin#market": {
    id: "admin-market",
    title: "Admin · Market & TradingView",
    purpose: "Live BTC chart and technical indicators for context when judging predictions.",
    steps: [
      { title: "Market view", body: "TradingView's live BTC chart and its technical-indicator gauge. Read-only: nothing here changes the model." },
    ],
  },
  "/admin#ai": {
    id: "admin-ai",
    title: "Admin · AI & Model Health",
    purpose: "Check the deployed model and tune when news counts as high impact.",
    steps: [
      { target: "text=Prediction engine in use", card: true, title: "Which engine predicted", body: "How many live articles were scored by the trained model versus the FinBERT fallback (used only if the model cannot score an article)." },
      { target: "text=News relevance filter", card: true, title: "Relevance filter", body: "Articles skipped as unrelated to Bitcoin, with the reason. Check this if you think good news is being dropped." },
      { target: "text=Impact Threshold Tuning", card: true, title: "Impact thresholds", body: "Drag the slider to set the predicted move that counts as High Impact. Lower = more alerts. Medium floor, batch interval and price-alert move are set below it." },
      { target: "text=WhatsApp Official Channel Rules", card: true, title: "WhatsApp channel", body: "Choose which predictions are auto-posted to the official channel (max 5 per cycle, never the same article twice)." },
      { target: "text=Apply Model & Notification Parameters", title: "Apply", body: "Nothing on this tab takes effect until you press Apply.", action: "Press Apply after changing a value" },
    ],
  },
  "/admin#performance": {
    id: "admin-performance",
    title: "Admin · Live Performance",
    purpose: "Measured accuracy of live predictions, and CSV export for reports.",
    steps: [
      { target: "text=Daily live accuracy", card: true, title: "Daily accuracy", body: "Only resolved predictions (3-hour window closed) are counted." },
      { target: "text=Calibration", card: true, title: "Calibration", body: "Accuracy grouped by model confidence." },
      { target: "text=Confusion matrix", card: true, title: "Confusion matrix", body: "Predicted versus actual direction." },
    ],
  },
  "/admin#engagement": {
    id: "admin-engagement",
    title: "Admin · Engagement & Announcements",
    purpose: "Send a message to every user and see how notifications are being delivered.",
    steps: [
      { target: "text=Broadcast an announcement", card: true, title: "Broadcast", body: "Write a title and message, pick severity and channels, then Send. Every active user sees it in their alert bell; push and e-mail follow each user's channel settings, and info/warning items respect their System Updates switch." },
      { target: "text=Delivery channels", card: true, title: "Delivery", body: "How many alerts went out per channel in the last 30 days." },
      { target: "text=Announcement history", card: true, title: "History", body: "Everything that was broadcast and when." },
    ],
  },
  "/admin#users": {
    id: "admin-users",
    title: "Admin · User management",
    purpose: "Invite, find and disable user accounts.",
    steps: [
      { target: "text=Invite user", title: "Invite", body: "Sends an invitation e-mail with a one-time link; the person sets their own password." },
      { target: "input[placeholder='Search name or email']", title: "Search & filter", body: "Search by name or e-mail and filter Active / Disabled." },
      { target: "text=Deactivate", title: "Deactivate", body: "Blocks sign-in but keeps the user's data, so the account can be re-activated later. Admin accounts are protected." },
    ],
  },
  "/admin#logs": {
    id: "admin-logs",
    title: "Admin · Pipeline & Audit Logs",
    purpose: "What the worker did and who did what.",
    steps: [
      { target: "text=Autonomous WhatsApp Channel Broadcasts", card: true, title: "Channel posts", body: "Every signal queued for the WhatsApp channel with its exact message." },
      { target: "text=System Audit Trails", card: true, title: "Audit trail", body: "Sign-ins, setting changes and admin actions with time and user." },
    ],
  },
};

export function guideKeyFor(pathname: string, adminTab?: string | null): string | null {
  if (pathname.startsWith("/admin")) return `/admin#${adminTab || "overview"}`;
  const clean = pathname.replace(/\/+$/, "") || "/dashboard";
  return GUIDES[clean] ? clean : null;
}

export const guideStorageKey = (userKey: string, guideId: string) => `fintrack_guide_v1_${guideId}_${userKey}`;
