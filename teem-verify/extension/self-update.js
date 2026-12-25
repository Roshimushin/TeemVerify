// Reloads the extension when scripts/update.ps1 has pulled new extension code.
// That script writes the latest extension commit into build.txt, after the new files are in
// place. Without a build.txt (no automatic updates on this computer) this does nothing.

const ALARM = "self-update";
const EVERY_MINUTES = 1;

async function buildOnDisk() {
  try {
    const res = await fetch(chrome.runtime.getURL("build.txt"), { cache: "no-store" });
    return res.ok ? (await res.text()).trim() : "";
  } catch {
    return ""; // no build.txt
  }
}

// `isBusy` says whether the background worker is in the middle of something.
async function reloadIfNew(isBusy) {
  const onDisk = await buildOnDisk();
  if (!onDisk) return;
  const { loadedBuild } = await chrome.storage.local.get("loadedBuild");
  if (loadedBuild === onDisk) return;

  // A reload closes Verify's own pages and stops running checks, so wait for a quiet moment.
  const openPages = await chrome.runtime.getContexts({ contextTypes: ["TAB", "POPUP"] });
  if (openPages.length || isBusy()) return;

  // Saved first, so a reload can never repeat for the same build.
  await chrome.storage.local.set({ loadedBuild: onDisk });
  chrome.runtime.reload();
}

export function startSelfUpdate(isBusy) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) reloadIfNew(isBusy);
  });
  chrome.alarms.get(ALARM).then((existing) => {
    if (!existing) chrome.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES });
  });
}
