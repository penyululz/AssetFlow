// The launcher's page. Everything it does goes through window.launcher (see preload.cjs).
const $ = (id) => document.getElementById(id);
const show = (id, visible) => ($(id).hidden = !visible);
let view = "start";

function say(text, kind) {
  const message = $("message");
  message.textContent = text || "";
  message.hidden = !text;
  message.className = kind || "";
}

/** Runs something that takes a while, with the button saying so and unable to be pressed twice. */
async function during(button, label, work) {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}

function row(list, term, value) {
  const name = document.createElement("dt");
  name.textContent = term;
  const address = document.createElement("dd");
  address.textContent = value;
  list.append(name, address);
}

async function render() {
  const state = await window.launcher.state();
  $("version").textContent = `Version ${state.version}.`;
  const host = state.host;
  show("host", Boolean(host));
  show("start", !host && view === "start");
  show("connect", !host && view === "connect");
  if (host) {
    const list = $("addresses");
    list.replaceChildren();
    if (host.named) row(list, "By name", host.named);
    for (const address of host.byAddress) row(list, "By address", address);
    if (host.byName && host.byName !== host.named) row(list, "By this computer's name", host.byName);
    if (host.byAddress.length === 0) row(list, "By address", "None: this computer is not connected to a network");
    $("advertised").textContent = host.advertised
      ? "Devices that use the connection tool can find this host by themselves."
      : "This host is not being found automatically at the moment (the network may not allow it). The addresses above still work.";
  }
  const authority = state.authority;
  $("certificate").textContent = authority ? `Chosen: ${authority.subject}. Fingerprint ${authority.fingerprint.slice(0, 29)}… Valid until ${authority.validTo}.` : "No certificate chosen yet.";
  $("trusted").textContent = authority ? (authority.installed ? "This certificate is already trusted on this computer." : "Not yet trusted on this computer.") : "";
  for (const id of ["find", "open-remote", "open-browser", "trust"]) $(id).disabled = id !== "find" && !authority;
}

$("open-local").addEventListener("click", async (event) => {
  const result = await during(event.currentTarget, "Opening…", () => window.launcher.openLocal());
  say(result.ok ? "" : result.reason, "problem");
  $("trust-local").hidden = !result.needsTrust;
});
$("save-certificate").addEventListener("click", async () => {
  const result = await window.launcher.saveCertificate();
  if (result.ok) say(`Saved to ${result.file}. Give this file to the people who will connect. It contains no password.`);
  else if (result.reason) say(result.reason, "problem");
});
for (const button of document.querySelectorAll("[data-guide]")) {
  button.addEventListener("click", async () => {
    if (!(await window.launcher.guide(button.dataset.guide))) say("That guide is not part of this installation.", "problem");
  });
}
for (const button of document.querySelectorAll("[data-admin]")) {
  button.addEventListener("click", async () => {
    const command = button.dataset.admin;
    if (command === "uninstall" && !window.confirm("Stop this computer being the host?\n\nNobody, on this computer or any other, will be able to open Asset Management until it is set up as the host again. The records stay on this computer and nothing is deleted.\n\nIf Asset Management is not opening, choose Cancel and use \"Repair or update the host's services\" instead.")) return;
    // One piece of administrator work at a time: while it runs, none of the others can be started.
    const others = [...document.querySelectorAll("[data-admin], #open-local, #go-install")].filter((other) => other !== button);
    for (const other of others) other.disabled = true;
    let result;
    try {
      result = await during(button, "Working. This can take a few minutes…", () => window.launcher.admin(command));
    } finally {
      for (const other of others) other.disabled = false;
    }
    say(result.output || (result.ok ? "Done." : "It was not done."), result.ok ? "" : "problem");
    await render();
  });
}
$("go-connect").addEventListener("click", () => {
  view = "connect";
  say("");
  void render();
});
$("back").addEventListener("click", () => {
  view = "start";
  say("");
  void render();
});
$("go-install").addEventListener("click", async (event) => {
  if (!window.confirm("Make this computer the host? It will keep everyone's records and should stay switched on. Windows will ask an administrator to approve.")) return;
  const result = await during(event.currentTarget, "Setting up. This takes a few minutes…", () => window.launcher.admin("install"));
  say(result.output || (result.ok ? "This computer is now the host." : "It was not set up."), result.ok ? "" : "problem");
  // The gateway writes the addresses a few seconds after it starts.
  for (let attempt = 0; attempt < 20 && result.ok; attempt++) {
    await render();
    if (!$("host").hidden) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
});
$("choose-certificate").addEventListener("click", async () => {
  const result = await window.launcher.chooseCertificate();
  if (!result.ok && result.reason) say(result.reason, "problem");
  else say("");
  await render();
});
$("find").addEventListener("click", async (event) => {
  const hosts = await during(event.currentTarget, "Looking…", () => window.launcher.discover());
  const list = $("found");
  list.replaceChildren();
  if (hosts.length === 0) {
    const none = document.createElement("li");
    none.textContent = "No host answered. Some networks do not allow devices to find each other: type the address shown on the host's screen instead.";
    list.append(none);
    return;
  }
  for (const host of hosts) {
    const item = document.createElement("li");
    const use = document.createElement("button");
    use.type = "button";
    use.textContent = `Use ${host.url}`;
    use.addEventListener("click", () => {
      $("address").value = host.url;
      say("An address found on the network is only a claim. It is checked against the certificate when you open it.");
    });
    const label = document.createElement("span");
    label.textContent = ` ${host.label} (${host.addresses.join(", ")})`;
    item.append(use, label);
    list.append(item);
  }
});
async function open(button, how) {
  const url = $("address").value.trim();
  if (!url) return say("Type the host's address, or look for hosts on this network.", "problem");
  const result = await during(button, "Checking the host…", () => how(url));
  say(result.ok ? "" : result.reason, "problem");
}
$("open-remote").addEventListener("click", (event) => open(event.currentTarget, window.launcher.openRemote));
$("open-browser").addEventListener("click", (event) => open(event.currentTarget, window.launcher.openBrowser));
$("trust").addEventListener("click", async (event) => {
  const result = await during(event.currentTarget, "Waiting for Windows…", () => window.launcher.trust());
  say(result.ok ? "The certificate is now trusted on this computer, for you. Your browser will accept the host." : result.reason, result.ok ? "" : "problem");
  await render();
});

void render();

$("trust-local").addEventListener("click", async (event) => {
  const result = await during(event.currentTarget, "Waiting for Windows…", () => window.launcher.trustLocal());
  say(result.ok ? "This computer now trusts the host's certificate. Press Open Asset Management." : result.reason, result.ok ? "" : "problem");
  if (result.ok) $("trust-local").hidden = true;
});