// Local stand-in for NVIDIA's chat completions API during e2e runs (Phase 7).
// It answers only emails whose subject carries a test marker; anything else
// gets a 400, which the app treats as "AI couldn't help" and keeps its
// rule-based result, so the other pipeline tests behave as with AI off.
// SYNTHETIC data only. Markers:
//   [ai:promo]            PROMOTIONAL, sure (0.97)
//   [ai:payment <id>]     PAYMENT_CONFIRMATION for order <id>
//   [ai:ship <id>]        SHIPPING_UPDATE, out for delivery, order <id>
//   [ai:uncertain]        UNCERTAIN but order-related
//   [ai:busy]             429 (Google-style "slow down": retried later)
import http from "node:http";

const PORT = Number(process.env.MOCK_NVIDIA_PORT ?? 3197);
const calls = [];

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const order = (id, over = {}) => ({
  order_number: id,
  order_date: null,
  currency: "INR",
  total_amount: 1299,
  items: [],
  return_window_days_stated: null,
  seller_name: null,
  shipment: {
    status: null,
    carrier: null,
    tracking_number: null,
    estimated_delivery: null,
    delivered_on: null,
  },
  return: { status: null },
  refund: { status: null, amount: null },
  ...over,
});

const answer = (category, confidence, orders, related = true) => ({
  classification: { category, is_order_related: related, confidence },
  merchant: { name: "Example Store", domain: "example-store.test" },
  orders,
  extraction: { missing_fields: [], requires_review: false },
});

function reply(subject) {
  let m;
  if (/\[ai:promo\]/.test(subject))
    return answer("PROMOTIONAL", 0.97, [], false);
  if ((m = /\[ai:payment ([^\]]+)\]/.exec(subject)))
    return answer("PAYMENT_CONFIRMATION", 0.95, [order(m[1])]);
  if ((m = /\[ai:ship ([^\]]+)\]/.exec(subject)))
    return answer("SHIPPING_UPDATE", 0.95, [
      order(m[1], {
        items: [
          {
            name: "Example kettle",
            quantity: 1,
            unit_price: 1299,
            category: "home",
            serial_number: null,
            warranty_months: null,
            non_returnable: false,
          },
        ],
        shipment: {
          status: "OUT_FOR_DELIVERY",
          carrier: null,
          tracking_number: null,
          estimated_delivery: null,
          delivered_on: null,
        },
      }),
    ]);
  if (/\[ai:uncertain\]/.test(subject)) return answer("UNCERTAIN", 0.4, []);
  return null;
}

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (url.pathname === "/") return send(res, 200, { ok: true });
    if (url.pathname === "/__calls") return send(res, 200, calls);
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        const user =
          body.messages?.find((m) => m.role === "user")?.content ?? "";
        const subject = /^Subject: (.*)$/m.exec(user)?.[1] ?? "";
        calls.push({
          auth: req.headers.authorization === "Bearer e2e-nvidia-key",
          model: body.model,
          format: body.response_format?.type,
          subject,
        });
        if (/\[ai:busy\]/.test(subject))
          return send(res, 429, { error: "rate limited" });
        const a = reply(subject);
        if (!a) return send(res, 400, { error: "no fixture for this email" });
        send(res, 200, {
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(a) },
            },
          ],
        });
      });
      return;
    }
    send(res, 404, { error: "not found" });
  })
  .listen(PORT, () => console.log(`mock NVIDIA API on ${PORT}`));
