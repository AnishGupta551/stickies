const tokenEl = document.getElementById("token");
const dbEl = document.getElementById("db");
const saveBtn = document.getElementById("save");
const statusEl = document.getElementById("status");

function load() {
  chrome.storage.sync.get(["sn_notion_token", "sn_notion_db"], (d) => {
    tokenEl.value = d["sn_notion_token"] || "";
    dbEl.value = d["sn_notion_db"] || "";
  });
}
load();

saveBtn.addEventListener("click", () => {
  const token = tokenEl.value.trim();
  const db = dbEl.value.trim();
  chrome.storage.sync.set({ sn_notion_token: token, sn_notion_db: db }, () => {
    statusEl.textContent = "Saved ✓";
    setTimeout(() => (statusEl.textContent = ""), 1500);
  });
});
