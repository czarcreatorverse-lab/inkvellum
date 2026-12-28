# @vellum-ink/mcp

MCP server and TypeScript SDK for [Vellum Ink](https://github.com/czarcreatorverse-lab/vellum-ink): AI inference on Ink, paid per call in USDC or USD₮0. No signup, and the agent's wallet needs no ETH unless it borrows.

```json
{
  "mcpServers": {
    "vellum-ink": {
      "command": "npx",
      "args": ["-y", "@vellum-ink/mcp"],
      "env": {
        "VELLUM_GATEWAY_URL": "https://gateway-production-7535651b.up.railway.app",
        "AGENT_PRIVATE_KEY": "0x…",
        "MAX_USD_PER_CALL": "0.25",
        "MAX_USD_PER_DAY": "5"
      }
    }
  }
}
```

Use a wallet made for this agent, holding only what it may spend.

**Tools:** `list_models`, `estimate_cost`, `chat_completion`, `verify_receipt`, `check_spend_limits`, `top_up_credits`, `check_credit_line`, `get_credit_score`, `borrow_for_inference`, `repay_loan`, `upgrade_credit_line`

## Limits

| Setting | Default | Effect |
| --- | --- | --- |
| `MAX_USD_PER_CALL` | `0.25` | Refuses to sign a quote above this |
| `MAX_USD_PER_DAY` | `5` | Rolling 24 hours, kept in `~/.vellum-ink/ledger.json` |
| Loop-breaker | always on | Refuses the 9th identical model and prompt within 10 minutes |

A call paid from the wallet costs its quote, which is priced from `max_tokens`, so keep that close to what you need. The gateway also sets a minimum, $0.002 by default. A call paid from prepaid credit costs only the tokens it used, with no minimum. The daily limit applies separately to money leaving the wallet, balance spent, and money borrowed.

## Borrowing

Set `VELLUM_CREDIT_POOL_ADDRESS`, open a line on the site's Credit page, and keep a little ETH on Ink in the agent's wallet for the transactions.

With `VELLUM_AUTO_BORROW=true`, an agent whose wallet cannot cover a call draws `AUTO_BORROW_CHUNK_USD` (default 5) for 7 days and carries on. It will not draw if the line is short, if total debt would pass `MAX_BORROW_USD` (default 5), if the daily limit is reached, or once the loop-breaker has tripped. This is real debt: it is never repaid automatically, and a loan more than 3 days late forfeits its backing.

Other settings: `VELLUM_PAY_WITH` (`USDC` or `USDT0`), `VELLUM_RECEIPT_SIGNER` (pins the key receipts are checked against), `VELLUM_LEDGER_PATH`.

## SDK

Set `VELLUM_GATEWAY_URL` and `AGENT_PRIVATE_KEY` as above.

```ts
import { clientFromEnv } from "@vellum-ink/mcp";

const { response, receipt, receiptCheck } = await clientFromEnv().chat({
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user", content: "Hello" }],
  max_tokens: 200,
});
```
