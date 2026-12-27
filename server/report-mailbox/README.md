# Report mailbox

Receives the reports of **Report a problem** in the app and keeps them in a private storage bucket. A small Cloudflare Worker (`worker.mjs`) with an R2 bucket. The app works without it: then the window offers GitHub only.

## Try it on your own computer

    node tools/mailbox-local.js

Keep it running and open the app on `http://127.0.0.1:5510` (`python tools/serve.py`). The window now has a Send button; reports arrive in `debug/reports/`. Nothing leaves the computer.

## Put it online

You need a Cloudflare account and Node.js. Cloudflare may ask for a payment method before it switches R2 on. In this folder:

    npx wrangler@4 login
    npx wrangler@4 r2 bucket create nest-reports
    npx wrangler@4 r2 bucket lifecycle add nest-reports delete-old reports/ --expire-days 90
    npx wrangler@4 deploy

Before `deploy`, put the address of your app in `ALLOWED_ORIGINS` in `wrangler.toml`. The last command shows the address of the mailbox. Put it, with `/report` behind it, in `js/report-mailbox.js` of the app.

Keep the bucket private: do not switch on public access or an r2.dev address.

**A message for every report** (optional): `npx wrangler@4 secret put NOTIFY_URL` with an address that accepts a plain text POST, such as a topic with a long random name on ntfy. Only the number and the size of the report are sent there.

## Read a report

Cloudflare dashboard, R2, `nest-reports`: download the .zip and drop it on the app. The text of the sender is shown, and the situation is opened when the drawings were included. Reports come from strangers: open them in the app, do not run anything from them.

## Limits

25 MB a report, 5 a minute from one address, 400 reports or 8 GB in total (then the mailbox says it is full and the app offers GitHub). Reports are deleted after 90 days by the lifecycle rule above, not by the Worker: do not skip that line, the app tells its users so. Only pages on `ALLOWED_ORIGINS` can send from a browser; that keeps other websites out, not someone who writes a program for it. The limits are for that.
