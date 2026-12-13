# Free cron wake-up with Cloudflare Workers

Free hosting tiers that sleep (Render/Railway free) can miss the 15-minute
candle close. SignalKit exposes a secured `POST /run-poll` endpoint: an
external cron can wake the bot and trigger one poll. Cloudflare Workers
Cron Triggers are free and run every minute if you want; every 15 minutes
is plenty here.

Honest scope: this **wakes** the Node bot wherever it lives (a free web
service that sleeps until an HTTP request arrives works well with this).
It does not replace the Node process. A full Workers port (strategy in a
Worker + D1 storage) is future work.

## Worker code
Create a Worker (dash.cloudflare.com → Workers → Create) with:

```js
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      fetch(env.BOT_URL + "/run-poll", {
        method: "POST",
        headers: { "x-test-secret": env.TEST_ALERT_SECRET }
      })
    );
  }
};
```

## wrangler.toml
```toml
name = "signalkit-cron"
main = "worker.js"
compatibility_date = "2026-01-01"

[triggers]
crons = ["*/15 * * * *"]

[vars]
BOT_URL = "https://your-bot-host.example.com"
# Set TEST_ALERT_SECRET as a secret, not a var:
#   npx wrangler secret put TEST_ALERT_SECRET
```

The secret must match `TEST_ALERT_SECRET` in the bot's environment.
`/run-poll` is rate-limited (5/hour/IP) and returns 401 without the secret.
