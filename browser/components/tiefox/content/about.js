/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Internal URL index (tiefox://about / tide://about). Classic script,
// no imports: the static part of the page renders without this file,
// and the full list is enumerated from the component registry the same
// way about:about does it, so pages added by later phases appear here
// automatically.

"use strict";

(function () {
  // Pages that are meaningless or misleading without parameters.
  const NEEDS_PARAMETERS = new Set([
    "blocked",
    "certificate",
    "certerror",
    "httpsonlyerror",
    "neterror",
    "reader",
  ]);

  // Easter-egg/debug pages are hidden on purpose: the collapsed
  // "hidden pages" section of this index used to list them with
  // working links, undoing HIDE_FROM_ABOUTABOUT.
  const HIDDEN_FROM_INDEX = new Set([
    "tiefox",
    "tidefox",
    "tiefox-debug",
    "tie-game",
    "easter-video",
  ]);

  // Never offer these as links from the index.
  const NO_LINK = new Set([
    "srcdoc",
    "crashparent",
    "crashcontent",
    "crashcontentjava",
    "crashgpu",
    "crashextensions",
  ]);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text != null) {
      node.textContent = text;
    }
    return node;
  }

  function pageEntry(name, flags) {
    const li = el("li");
    const main = "tiefox://" + name;
    if (NO_LINK.has(name)) {
      li.appendChild(el("span", "tf-mono", main));
    } else {
      const link = el("a", "tf-mono", main);
      link.href = main;
      li.appendChild(link);
    }
    if (NEEDS_PARAMETERS.has(name)) {
      li.appendChild(el("span", "tf-chip", "パラメータが必要"));
    }
    if (flags & Ci.nsIAboutModule.URI_IS_ERROR_PAGE) {
      li.appendChild(el("span", "tf-chip", "エラー画面"));
    }
    const alt = el("span", "tf-alt-spellings");
    for (const spelling of ["tide://" + name, "firefox://" + name, "about:" + name]) {
      if (NO_LINK.has(name)) {
        alt.appendChild(el("span", null, spelling));
      } else {
        const link = el("a", null, spelling);
        link.href = spelling;
        alt.appendChild(link);
      }
      alt.appendChild(document.createTextNode("  "));
    }
    li.appendChild(alt);
    li.dataset.name = name;
    return li;
  }

  function collectPages() {
    const visible = [];
    const hidden = [];
    const rx = /@mozilla\.org\/network\/protocol\/about;1\?what=(.*)$/;
    for (const cid in Cc) {
      const result = cid.match(rx);
      if (!result) {
        continue;
      }
      const name = result[1];
      if (HIDDEN_FROM_INDEX.has(name)) {
        continue;
      }
      let flags = 0;
      try {
        const module = Cc[cid].getService(Ci.nsIAboutModule);
        flags = module.getURIFlags(Services.io.newURI("about:" + name));
      } catch (e) {
        // A registered name whose module cannot be instantiated is
        // still listed, marked as hidden, instead of silently dropped.
        hidden.push({ name, flags: Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT });
        continue;
      }
      if (flags & Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT) {
        hidden.push({ name, flags });
      } else {
        visible.push({ name, flags });
      }
    }
    const byName = (a, b) => a.name.localeCompare(b.name);
    visible.sort(byName);
    hidden.sort(byName);
    return { visible, hidden };
  }

  function render() {
    const { visible, hidden } = collectPages();
    const pagesList = document.getElementById("pages");
    const hiddenList = document.getElementById("hidden-pages");
    for (const { name, flags } of visible) {
      pagesList.appendChild(pageEntry(name, flags));
    }
    for (const { name, flags } of hidden) {
      hiddenList.appendChild(pageEntry(name, flags));
    }
    document.getElementById("count").textContent =
      visible.length + " ページ";
    if (hidden.length) {
      document.getElementById("hidden-details").hidden = false;
    }

    const filter = document.getElementById("filter");
    filter.addEventListener("input", () => {
      const needle = filter.value.trim().toLowerCase();
      for (const list of [pagesList, hiddenList]) {
        for (const li of list.children) {
          li.hidden = !!needle && !li.dataset.name.includes(needle);
        }
      }
    });

    // tiefox://about?filter=config deep-links a filtered index.
    try {
      const initial = new URLSearchParams(location.search).get("filter");
      if (initial) {
        filter.value = initial;
        filter.dispatchEvent(new Event("input"));
      }
    } catch (e) {}
  }

  try {
    render();
  } catch (e) {
    document.getElementById("count").textContent = "取得できませんでした";
    document.getElementById("list-note").textContent =
      "内部ページの一覧を取得できませんでした（" + e.message + "）。" +
      "上の「TieFoxのページ」から主要ページへは移動できます。";
    console.error(e);
  }
})();
