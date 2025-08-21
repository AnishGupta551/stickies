// background.js — handles Notion API calls from content script (MV3 service worker)

const NOTION_VER = "2022-06-28"; // stable Notion API version

// Map noteId -> notion pageId so re-sends update instead of creating new rows
const MAP_KEY = "snx_notion_map";

function getNotePageMap() {
  return new Promise((resolve) => {
    chrome.storage.local.get([MAP_KEY], (d) => resolve(d[MAP_KEY] || {}));
  });
}

function setNotePageMap(map) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [MAP_KEY]: map }, resolve);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "SEND_TO_NOTION") {
    (async () => {
      try {
        const cfg = await getNotionConfig();
        if (!cfg.token || !cfg.databaseId) {
          sendResponse({ ok: false, error: "Missing Notion token or database ID (set in Options)." });
          return;
        }
        const { token, databaseId } = cfg;

        // Upsert: update if we have a prior pageId for this noteId; otherwise create and remember it
        const result = await upsertNotionPage(token, databaseId, msg.payload);
        sendResponse({ ok: true, pageId: result.pageId });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true; // keep channel open for async
  }
});

function getNotionConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(["sn_notion_token", "sn_notion_db"], (d) => {
      resolve({
        token: d["sn_notion_token"] || "",
        databaseId: d["sn_notion_db"] || ""
      });
    });
  });
}

async function upsertNotionPage(token, databaseId, payload) {
  const map = await getNotePageMap();
  const existingPageId = map[payload.noteId];

  if (existingPageId) {
    await updateNotionPageSmart(token, databaseId, existingPageId, payload);
    return { pageId: existingPageId };
  } else {
    const created = await createNotionPageSmart(token, databaseId, payload);
    map[payload.noteId] = created.id;
    await setNotePageMap(map);
    return { pageId: created.id };
  }
}

// CREATE — returns created page object (includes .id)
async function createNotionPageSmart(token, databaseId, payload) {
  // Get DB schema so we can map properties robustly
  const db = await notionFetch(token, `/v1/databases/${databaseId}`, { method: "GET" });
  const props = db.properties || {};

  // Required: title property (any name)
  const titleKey = Object.keys(props).find((k) => props[k]?.type === "title");
  if (!titleKey) throw new Error("No title property in the target Notion database.");

  // Optional URL property named "URL" (case-insensitive, must be url type)
  const urlKey =
    Object.keys(props).find((k) => props[k]?.type === "url" && k.toLowerCase() === "url") || null;

  // Optional rich_text properties: "Content" and/or "Text" (case-insensitive)
  const contentKey =
    Object.keys(props).find((k) => props[k]?.type === "rich_text" && k.toLowerCase() === "content") ||
    null;

  const textKey =
    Object.keys(props).find((k) => props[k]?.type === "rich_text" && k.toLowerCase() === "text") ||
    null;

  const body = {
    parent: { database_id: databaseId },
    properties: {
      [titleKey]: { title: [{ type: "text", text: { content: payload.title } }] }
    },
    children: []
  };

  // URL — set property if exists, else add as first paragraph block
  if (urlKey) {
    body.properties[urlKey] = { url: payload.url };
  } else {
    body.children.push(paragraph(`URL: ${payload.url}`));
  }

  // Merge note lines to a single rich_text string (you can keep line breaks)
  const contentText = (payload.lines || []).join("\n").trim();

  // Update rich_text properties if present
  if (contentKey && contentText) {
    body.properties[contentKey] = {
      rich_text: [{ type: "text", text: { content: contentText } }]
    };
  }
  if (textKey && contentText) {
    body.properties[textKey] = {
      rich_text: [{ type: "text", text: { content: contentText } }]
    };
  }

  // If neither Content nor Text columns exist, append lines as blocks
  if (!contentKey && !textKey) {
    (payload.lines || []).forEach((line) => {
      if (!line) {
        body.children.push(paragraph("")); // blank line
        return;
      }
      if (/^\s*[•\-]\s+/.test(line)) {
        body.children.push(bullet(line.replace(/^\s*[•\-]\s+/, "")));
      } else {
        body.children.push(paragraph(line));
      }
    });
  }

  const created = await notionFetch(token, "/v1/pages", {
    method: "POST",
    body: JSON.stringify(body)
  });
  return created;
}

// UPDATE — overrides title/url/properties and replaces children blocks if needed
async function updateNotionPageSmart(token, databaseId, pageId, payload) {
  // Re-read DB to map properties just like in create
  const db = await notionFetch(token, `/v1/databases/${databaseId}`, { method: "GET" });
  const props = db.properties || {};

  const titleKey = Object.keys(props).find((k) => props[k]?.type === "title");
  if (!titleKey) throw new Error("No title property in the target Notion database.");

  const urlKey =
    Object.keys(props).find((k) => props[k]?.type === "url" && k.toLowerCase() === "url") || null;

  const contentKey =
    Object.keys(props).find((k) => props[k]?.type === "rich_text" && k.toLowerCase() === "content") ||
    null;

  const textKey =
    Object.keys(props).find((k) => props[k]?.type === "rich_text" && k.toLowerCase() === "text") ||
    null;

  const contentText = (payload.lines || []).join("\n").trim();

  // 1) Update page properties
  const newProps = {
    [titleKey]: { title: [{ type: "text", text: { content: payload.title } }] }
  };
  if (urlKey) newProps[urlKey] = { url: payload.url };
  if (contentKey) newProps[contentKey] = { rich_text: [{ type: "text", text: { content: contentText } }] };
  if (textKey) newProps[textKey] = { rich_text: [{ type: "text", text: { content: contentText } }] };

  await notionFetch(token, `/v1/pages/${pageId}`, {
    method: "PATCH",
    body: JSON.stringify({ properties: newProps })
  });

  // 2) If there's NO rich_text column to hold the content, replace the page's children blocks
  if (!contentKey && !textKey) {
    // a) delete (archive) existing children blocks
    const existing = await notionFetch(token, `/v1/blocks/${pageId}/children`, { method: "GET" });
    for (const block of existing.results || []) {
      await notionFetch(token, `/v1/blocks/${block.id}`, {
        method: "PATCH",
        body: JSON.stringify({ archived: true })
      });
    }

    // b) add new children from lines
    const children = [];
    (payload.lines || []).forEach((line) => {
      if (!line) {
        children.push(paragraph(" "));
      } else if (/^\s*[•\-]\s+/.test(line)) {
        children.push(bullet(line.replace(/^\s*[•\-]\s+/, "")));
      } else {
        children.push(paragraph(line));
      }
    });

    if (children.length) {
      await notionFetch(token, `/v1/blocks/${pageId}/children`, {
        method: "PATCH",
        body: JSON.stringify({ children })
      });
    }
  }
}

// Helpers for building blocks
function paragraph(text) {
  return {
    object: "block",
    type: "paragraph",
    paragraph: {
      rich_text: [{ type: "text", text: { content: text || " " } }]
    }
  };
}

function bullet(text) {
  return {
    object: "block",
    type: "bulleted_list_item",
    bulleted_list_item: {
      rich_text: [{ type: "text", text: { content: text } }]
    }
  };
}

async function notionFetch(token, path, init) {
  const res = await fetch(`https://api.notion.com${path}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${token}`,
      "Notion-Version": NOTION_VER,
      "Content-Type": "application/json",
      ...(init?.headers || {})
    }
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Notion ${res.status}: ${txt || res.statusText}`);
  }
  if (res.status === 204) return null;
  return res.json();
}
