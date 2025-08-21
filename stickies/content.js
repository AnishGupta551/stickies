// content.js — injects UI, manages notes, persists to chrome.storage, sends to Notion
(function () {
  const EXT_NS = "snx";

  if (!document.querySelector(".sn-add-btn")) {
    const addBtn = document.createElement("button");
    addBtn.className = "sn-add-btn";
    addBtn.textContent = "Note +";
    addBtn.title = "Add sticky note";
    addBtn.addEventListener("click", () => createNote());
    document.documentElement.appendChild(addBtn);

    const helpBtn = document.createElement("button");
    helpBtn.className = "sn-help-btn";
    helpBtn.textContent = "?";
    helpBtn.title = "Help with Notion setup";
    helpBtn.addEventListener("click", () => toggleHelpBox());
    document.documentElement.appendChild(helpBtn);

    const helpBox = document.createElement("div");
    helpBox.className = "sn-help-box sn-hidden";
    helpBox.innerHTML = `
      <strong>How to Set Up Notion Integration</strong><br>
      1. Open <code>chrome://extensions</code>, click your extension's <em>Details</em>.<br>
      2. Click <em>Extension Options</em> and paste your Notion token and database ID.<br>
      3. In Notion, share the database with your integration (from the database's Share menu).<br>
      4. Click <em>Save</em> in Options, then refresh this page.<br>
      Your notes will be saved to that database when you click the ⤴︎ button.
    `;
    document.documentElement.appendChild(helpBox);

    function toggleHelpBox() {
      helpBox.classList.toggle("sn-hidden");
    }
  }

  const pageKey = (() => {
    try {
      const u = new URL(location.href);
      return `${u.origin}${u.pathname}`;
    } catch {
      return location.href;
    }
  })();

  let notes = [];
  let zCounter = 10;

  chrome.storage.local.get([EXT_NS], (data) => {
    const bucket = data[EXT_NS] || {};
    notes = bucket[pageKey] || [];
    notes.forEach(attachNoteToDOM);
  });

  let saveTimer = null;
  function saveNotes() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      chrome.storage.local.get([EXT_NS], (data) => {
        const bucket = data[EXT_NS] || {};
        bucket[pageKey] = notes;
        chrome.storage.local.set({ [EXT_NS]: bucket });
      });
    }, 200);
  }

  function uid() {
    return `n_${Math.random().toString(36).slice(2, 9)}`;
  }

  function showToast(msg) {
    let t = document.querySelector(".sn-toast");
    if (!t) {
      t = document.createElement("div");
      t.className = "sn-toast";
      t.style.pointerEvents = "none";
      t.style.zIndex = "2147483647";
      document.documentElement.appendChild(t);
    }
    t.textContent = msg;
    t.classList.remove("sn-hidden");
    clearTimeout(t._hideTimer);
    t._hideTimer = setTimeout(() => t.classList.add("sn-hidden"), 2000);
  }

  function createNote(initial = {}) {
    const n = {
      id: uid(),
      title: initial.title || "",
      html: initial.html || "",
      x: initial.x ?? 120 + Math.random() * 40,
      y: initial.y ?? 120 + Math.random() * 40,
      w: initial.w || 320,
      h: initial.h || null,
      minimized: !!initial.minimized,
      createdAt: Date.now()
    };
    notes.push(n);
    attachNoteToDOM(n);
    saveNotes();
  }

  function attachNoteToDOM(note) {
    const el = document.createElement("div");
    el.className = "sn-note";
    el.style.left = `${note.x}px`;
    el.style.top = `${note.y}px`;
    el.style.width = `${note.w}px`;
    if (note.h) el.style.height = `${note.h}px`;
    if (note.minimized) el.classList.add("minimized");
    el.dataset.noteId = note.id;

    const header = document.createElement("div");
    header.className = "sn-header";
    header.addEventListener("mousedown", startDrag);

    const title = document.createElement("input");
    title.className = "sn-title";
    title.placeholder = "Untitled";
    title.value = note.title || "";
    title.addEventListener("input", () => {
      note.title = title.value;
      saveNotes();
    });

    const headBtns = document.createElement("div");
    headBtns.className = "sn-head-btns";

    const btnMin = iconBtn("_ ", "Minimize / Expand", () => toggleMin(note, el, header));

    // --- Send to Notion button (fixed, includes noteId) ---
    const btnSend = iconBtn("⤴︎", "Send to Notion", () => {
      showToast("Sending to Notion...");
      const payload = buildNotionPayload(note);
      chrome.runtime.sendMessage(
        { type: "SEND_TO_NOTION", payload: { ...payload, noteId: note.id } },
        (resp) => {
          if (chrome.runtime.lastError) {
            showToast("Notion error: " + chrome.runtime.lastError.message);
          } else if (resp?.ok) {
            showToast("Saved to Notion ✓");
          } else {
            showToast("Notion failed");
          }
        }
      );
    });

    // --- Close (delete) button ---
    const btnClose = iconBtn("✕", "Delete note", () => {
      el.remove();
      notes = notes.filter((x) => x.id !== note.id);
      saveNotes();
      showToast("Deleted");
    });
    btnClose.classList.add("sn-icon-danger");

    headBtns.append(btnMin, btnSend, btnClose);
    header.append(title, headBtns);

    const toolbar = document.createElement("div");
    toolbar.className = "sn-toolbar";

    const bBold = smallBtn("B", () => exec("bold"));
    bBold.style.fontWeight = "700";
    const bItal = smallBtn("I", () => exec("italic"));
    bItal.style.fontStyle = "italic";
    const bUndr = smallBtn("U", () => exec("underline"));
    bUndr.style.textDecoration = "underline";
    const bBul = smallBtn("•", () => exec("insertUnorderedList"));

    toolbar.append(bBold, bItal, bUndr, bBul);

    const content = document.createElement("div");
    content.className = "sn-content";
    content.contentEditable = "true";
    content.spellcheck = true;
    content.innerHTML = note.html || "";

    content.addEventListener("input", () => {
      note.html = content.innerHTML;
      saveNotes();
    });

    content.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        document.execCommand(e.shiftKey ? "outdent" : "indent");
      }
    });

    content.addEventListener("keyup", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "u") {
        e.preventDefault();
        exec("underline");
      }
    });

    el.append(header, toolbar, content);
    document.documentElement.appendChild(el);
    makeResizable(el, note);
  }

  function iconBtn(txt, title, onClick) {
    const b = document.createElement("button");
    b.className = "sn-icon-btn";
    b.type = "button";
    b.textContent = txt;
    b.title = title;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function smallBtn(txt, onClick) {
    const b = document.createElement("button");
    b.className = "sn-small-btn";
    b.type = "button";
    b.textContent = txt;
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function exec(cmd) {
    document.execCommand("styleWithCSS", false, true);
    document.execCommand(cmd, false, null);
  }

  function startDrag(e) {
    if (e.target.closest("input, button, select")) return;
    const noteEl = e.currentTarget.parentElement;
    const id = noteEl.dataset.noteId;
    const note = notes.find((n) => n.id === id);
    if (!note) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = noteEl.getBoundingClientRect();
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;

    function onMove(ev) {
      const cx = ev.clientX;
      const cy = ev.clientY;
      noteEl.style.left = cx - offsetX + "px";
      noteEl.style.top = cy - offsetY + "px";
    }

    function onUp() {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      const rect2 = noteEl.getBoundingClientRect();
      note.x = Math.round(rect2.left);
      note.y = Math.round(rect2.top);
      saveNotes();
    }

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  function makeResizable(el, note) {
    el.style.resize = "both";
    el.style.overflow = "auto";
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      note.w = Math.round(rect.width);
      note.h = Math.round(rect.height);
      saveNotes();
    });
    ro.observe(el);
  }

  function toggleMin(note, el, header) {
    const prevHeight = el.getBoundingClientRect().height;
    note.minimized = !note.minimized;
    el.classList.toggle("minimized", note.minimized);
    if (note.minimized) {
      note._prevHeight = prevHeight;
      el.style.height = `${header.offsetHeight}px`;
    } else {
      el.style.height = `${note._prevHeight || note.h || 300}px`;
    }
  }

  function buildNotionPayload(note) {
    const title = note.title?.trim() || "Untitled";
    const url = location.href;
    const root = document.createElement("div");
    root.innerHTML = String(note.html || "");

    const lines = [];

    // Push each visible line separately (handles <br> too via innerText)
    const pushLines = (text) => {
      text
        .replace(/\u00A0/g, " ") // nbsp -> space
        .split(/\r?\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((s) => lines.push(s));
    };

    // Get the LI's main text without its nested lists
    const liMainText = (li) => {
      const clone = li.cloneNode(true);
      clone.querySelectorAll("ul,ol").forEach((n) => n.remove());
      return clone.textContent.replace(/\s+/g, " ").trim();
    };

    // Walk the DOM and collect lines
    const walk = (node) => {
      if (!node) return;

      // Lists: each <li> becomes a bullet line; then recurse into any nested lists
      if (
        node.nodeType === Node.ELEMENT_NODE &&
        (node.tagName === "UL" || node.tagName === "OL")
      ) {
        node.querySelectorAll(":scope > li").forEach((li) => {
          const main = liMainText(li);
          if (main) lines.push("• " + main); // background.js turns "• " into bullets
          li.querySelectorAll(":scope > ul, :scope > ol").forEach(walk); // nested lists
        });
        return;
      }

      // For block-ish elements, walk children so we don't glue text + lists together
      if (
        node.nodeType === Node.ELEMENT_NODE &&
        /^(DIV|P|SECTION|ARTICLE|H1|H2|H3|H4|H5|H6)$/i.test(node.tagName)
      ) {
        node.childNodes.forEach(walk);
        return;
      }

      // Text nodes: split on visual line breaks
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = node.textContent || "";
        if (txt.trim()) pushLines(txt);
        return;
      }

      // Any other element: fall back to its innerText split (covers <br> inside spans, etc.)
      if (node.nodeType === Node.ELEMENT_NODE) {
        const txt = node.innerText || "";
        if (txt.trim()) pushLines(txt);
      }
    };

    root.childNodes.forEach(walk);

    return { title, url, lines };
  }
})();
