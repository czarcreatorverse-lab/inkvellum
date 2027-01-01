# @vellum-ink/mcp

MCP server and TypeScript SDK for [inkVellum](https://github.com/czarcreatorverse-lab/inkvellum): AI inference on Ink, paid per call in USDC or USD₮0. No signup, and the agent's wallet needs no ETH unless it borrows.

```json
{
  "mcpServers": {
    "inkvellum": {
      "command": "npx",
      "args": ["-y", "@vellum-ink/mcp"],
      "env": {
        "INKVELLUM_GATEWAY_URL": "https://gateway-production-7535651b.up.railway.app",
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
| `MAX_USD_PER_DAY` | `5` | Rolling 24 hours, kept in `~/.inkvellum/ledger.json` |
| Loop-breaker | always on | Refuses the 9th identical model and prompt within 10 minutes |

A call paid from the wallet costs its quote, which is priced from `max_tokens`. That covers the model's thinking as well as its answer, so if it is too low you can pay and get no answer. Allow 1,000 or more, or set `reasoning_effort` to `low` for simple questions. The gateway also sets a minimum, $0.002 by default. A call paid from prepaid credit costs only the tokens it used, with no minimum. The daily limit applies separately to money leaving the wallet and balance spent. New borrowing must also fit beside whatever was already borrowed or spent that day.

## Borrowing

**On Tydro, live now.** A sponsor with collateral on Tydro (Aave v3 on Ink) approves this agent on the site's Credit page. Set `TYDRO_DELEGATOR_ADDRESS` to the sponsor's wallet, and keep a little ETH on Ink in the agent's wallet for the transactions.

- The agent receives real USDC. **The sponsor owes the debt**, at Tydro's variable rate.
- The sponsor's allowance is used up as the agent borrows. Repaying lowers the debt but does not refill it.
- Repaying what the agent itself borrowed is always allowed. Anything beyond that, such as interest, counts toward `MAX_USD_PER_DAY`.
- Borrowing is refused if it would take the sponsor's health factor below 1.5. This check is in this package, not in Tydro: anyone holding the agent's key can still borrow up to the allowance.

**On the inkVellum pool, after its audit.** Set `INKVELLUM_CREDIT_POOL_ADDRESS`. `CREDIT_RAIL` picks `tydro`, `inkvellum-pool`, or `auto`, which tries Tydro first.

With `INKVELLUM_AUTO_BORROW=true`, an agent whose wallet cannot cover a call borrows `AUTO_BORROW_CHUNK_USD` (default 5), or more if one call needs it, and carries on. It will not if the allowance or line is short, if its unpaid debt would pass `MAX_BORROW_USD` (default 5), if borrowing and spending together reach the daily limit, or once the loop-breaker has tripped. This is real debt and is never repaid automatically. An inkVellum pool loan more than 3 days late forfeits its backing.

What the agent owes on Tydro is tracked in its ledger file, because Tydro only knows the sponsor's total. Deleting that file resets the count.

Other settings: `INKVELLUM_PAY_WITH` (`USDC` or `USDT0`), `INKVELLUM_RECEIPT_SIGNER` (pins the key receipts are checked against), `INKVELLUM_LEDGER_PATH`.

Upgrading from 0.2.0 or earlier: the old `VELLUM_` names still work, and an existing `~/.vellum-ink/ledger.json` stays in use.

## SDK

Set `INKVELLUM_GATEWAY_URL` and `AGENT_PRIVATE_KEY` as above.

```ts
import { clientFromEnv } from "@vellum-ink/mcp";

const { response, receipt, receiptCheck } = await clientFromEnv().chat({
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user", content: "Hello" }],
  max_tokens: 1000, // covers thinking too
});
```
