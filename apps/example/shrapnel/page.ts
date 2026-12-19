/** Serve the trial shell. Only the signed-in dashboard API returns run data. */
export function trialPage() {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <meta name="color-scheme" content="light dark">
 <title>Shrapnel trial · Junior</title>
 <link rel="stylesheet" href="/shrapnel-ui/lab.css">
 <script src="/shrapnel-ui/lab.js" defer></script>
</head>
<body>
<main>
 <header><a href="/" aria-label="Junior home"><svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="currentColor"/><path d="M9 12v6a7 7 0 0 0 14 0v-6M16 9v5" fill="none" stroke="var(--paper)" stroke-width="3" stroke-linecap="round"/></svg> Junior</a><span>/</span> Shrapnel lab<a id="again" href="/shrapnel" hidden>New run</a></header>
 <h1>One SDK, four services</h1>
 <p class="deck">Shrapnel runs these sample checks on Cloudflare without a repository, a model call or a Sandbox.</p>
 <div id="signin" hidden><a class="button" target="_blank" rel="noopener" href="/">Sign in to Junior ↗</a> <button id="resume">Continue after sign-in</button></div>
 <section id="intro">
   <div class="mini" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
   <h2>Which upgrades are ready for review?</h2>
   <p>Decide what to do about a shared dependency, then see how a passing or failing check changes the answer.</p>
   <button data-move="start" class="primary" disabled>Run on Cloudflare</button>
 </section>
 <section id="run" hidden>
    <div class="pair"><h2>Checks</h2><span id="count"></span></div>
    <ul id="services"></ul>
    <div class="decision" aria-live="polite">
      <h2 id="question"></h2>
      <p id="detail"></p>
      <div id="options" class="actions"></div>
    </div>
    <div class="pair fine"><span id="task-count"></span><button id="replay" class="link">Replay</button></div>
 </section>
 <p id="feedback" role="status"></p>
 <section id="handoff" hidden>
   <div class="pair"><h2>Ask Junior</h2><code id="reference"></code></div>
   <p id="prompt"></p>
   <div class="actions"><button id="ask">Send in a private Space</button><button id="copy" class="link">Copy prompt</button><a id="open" hidden>Open Space ↗</a></div>
   <p class="fine" id="send-note">Sending creates a private Space and uses your usual Junior model. The Lead can read the result. Only you can change the run.</p>
   <p id="ask-note" role="status"></p>
 </section>
 <footer>Sample data only <span>·</span> Runs expire 24 hours after the last change.</footer>
 <noscript>Enable JavaScript to run this trial.</noscript>
</main>
</body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      },
    },
  );
}
