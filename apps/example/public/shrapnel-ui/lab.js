const byId = (id) => document.getElementById(id);
const base = "/api/plugins/shrapnel/";
const initial = new URL(location.href).searchParams.get("run");
let current;
let space;
let busy = false;
let sentVersion;

function node(tag, value, style) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (style) element.className = style;
  return element;
}
function option(label, move, primary = false) {
  const button = node("button", label, primary ? "primary" : "");
  button.dataset.move = move;
  byId("options").append(button);
}

function display(run, write) {
  current = run;
  history.replaceState(null, "", "/shrapnel?run=" + run.id);
  byId("intro").hidden = true;
  byId("run").hidden = false;
  byId("again").hidden = false;
  const { status, services, launched, finding } = run.view;
  const green = services.filter((service) => service.status === "Green").length;
  byId("count").textContent = green + " of 4 green";
  byId("services").replaceChildren(
    ...services.map((service) => {
      const item = node("li", "");
      item.append(
        node("strong", service.name),
        node("span", service.detail, "evidence"),
        node("span", service.status, "state " + service.status),
      );
      return item;
    }),
  );
  byId("task-count").textContent =
    launched === 0
      ? write
        ? "Decision saved · 0 new Tasks"
        : "Replay · 0 new Tasks"
      : launched === 1
        ? "1 new Task · 3 results reused"
        : "4 Tasks started";
  byId("options").replaceChildren();
  byId("detail").textContent = status === "complete" ? finding : "";
  let question;
  if (status === "question") {
    question = "What should happen to search?";
    option("Skip search for now", "skip", true);
    option("Wait for the dependency", "wait");
  } else if (
    status === "waiting" &&
    services.some((s) => s.status === "Running")
  ) {
    question = "How did the billing checks finish?";
    option("Pass billing", "pass", true);
    option("Fail billing", "fail");
  } else if (status === "waiting") {
    question = "Search still needs the shared dependency.";
    option("Update dependency and pass search", "resolve", true);
  } else {
    question = "Review summary";
  }
  byId("question").textContent = question;
  byId("handoff").hidden = false;
  byId("reference").textContent = run.id;
  byId("prompt").textContent =
    "Use shrapnel_trial to read run " +
    run.id +
    ". Which of the four simulated SDK upgrades are ready for review? Include any blocked, pending, failed or skipped services in one short answer. Use only this trial. Don’t call GitHub or start a Sandbox.";
  byId("ask").hidden = sentVersion === run.version;
  byId("ask").textContent = space
    ? "Send updated checks"
    : "Send in a private Space";
  byId("ask-note").textContent = "";
}

async function trial(path, write = false) {
  const response = await fetch(base + path, {
    redirect: "error",
    cache: "no-store",
    method: write ? "POST" : "GET",
    headers: write ? { "x-shrapnel-trial": "1" } : {},
  });
  if (response.status === 401) {
    byId("signin").hidden = false;
    byId("intro").hidden = byId("run").hidden = byId("handoff").hidden = true;
    space = sentVersion = undefined;
    byId("open").hidden = true;
    return;
  }
  if (response.status === 409 && write && current) {
    await trial(current.id);
    byId("feedback").textContent =
      "This run changed in another window. Check the latest results.";
    return;
  }
  if (!response.ok) {
    byId("again").hidden = false;
    throw new Error(
      response.status === 404
        ? "No run found for this account. Start a new run."
        : "Couldn’t reach the trial. Try again.",
    );
  }
  byId("signin").hidden = true;
  if (path === "session") {
    byId("intro").hidden = false;
    return;
  }
  display(await response.json(), write);
}

function resume() {
  const id = current?.id ?? initial;
  return trial(id && /^[0-9a-f]{16}$/.test(id) ? id : "session");
}

async function post(path, data) {
  const response = await fetch(path, {
    redirect: "error",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok)
    throw new Error(
      space
        ? "Couldn’t send the prompt. Retry or open the Space and paste the prompt."
        : "Couldn’t create a private Space. Sign in and try again.",
    );
  return response.json();
}

async function ask() {
  if (!current || sentVersion === current.version) return;
  const version = current.version;
  await trial(current.id);
  if (!byId("signin").hidden) return;
  if (current.version !== version) {
    byId("ask-note").textContent =
      "The checks changed. Review them before sending.";
    return;
  }
  if (!space) {
    const created = await post("/api/spaces", {
      name: "Shrapnel trial · " + current.id.slice(0, 6),
      kind: "lead",
      visibility: "private",
    });
    if (
      created.visibility !== "private" ||
      !created.id ||
      !created.rootThreadId
    )
      throw new Error("Couldn’t verify a private Space. No prompt sent.");
    space = created;
    byId("open").href = "/spaces/" + encodeURIComponent(space.id);
    byId("open").hidden = false;
    byId("send-note").textContent =
      "Updates go to this private Space and use your normal Junior model.";
  }
  await post(
    "/api/threads/" + encodeURIComponent(space.rootThreadId) + "/messages",
    {
      message: byId("prompt").textContent,
      idempotencyKey: "shrapnel-" + current.id + "-" + current.version,
      uploadIds: [],
    },
  );
  sentVersion = current.version;
  byId("ask").hidden = true;
  byId("ask-note").textContent = "Sent. Open the Space to see Junior’s reply.";
}

async function act(action) {
  if (busy) return;
  busy = true;
  for (const button of document.querySelectorAll("button"))
    button.disabled = true;
  byId("feedback").textContent = "";
  try {
    await action();
  } catch (error) {
    byId("feedback").textContent =
      error instanceof TypeError
        ? "Connection failed. Check your sign-in and try again."
        : error.message;
  } finally {
    busy = false;
    for (const button of document.querySelectorAll("button"))
      button.disabled = false;
  }
}
document.addEventListener("click", (event) => {
  const move = event.target.closest("button")?.dataset.move;
  if (move)
    void act(() =>
      trial(
        move === "start"
          ? move
          : current.id + "/" + current.version + "/" + move,
        true,
      ),
    );
});
byId("resume").onclick = () => act(resume);
byId("replay").onclick = () => act(() => trial(current.id));
byId("ask").onclick = () => act(ask);
byId("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(byId("prompt").textContent);
    byId("ask-note").textContent = "Copied. Paste into a private web Thread.";
  } catch {
    window.getSelection()?.selectAllChildren(byId("prompt"));
    byId("ask-note").textContent =
      "Copy the selected prompt and paste it into a private web Thread.";
  }
};
void act(resume);
