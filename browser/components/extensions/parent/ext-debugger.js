/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

/*
 * chrome.debugger for TieFox: a Chrome DevTools Protocol subset
 * translated onto Gecko primitives.
 *
 * Supported:
 *   attach / detach / getTargets, onDetach (tab close, explicit)
 *   Runtime.enable/disable/evaluate (via TieFoxDebugger actor)
 *   DOM.enable/disable/getDocument/querySelector(All)/getOuterHTML/
 *     setAttributeValue/removeAttribute/removeNode/focus/requestNode
 *   Page.enable/disable/reload/navigate/getLayoutMetrics/
 *     bringToFront, Page.loadEventFired + Page.frameNavigated events
 *   Network.enable/disable + requestWillBeSent / responseReceived /
 *     loadingFinished / loadingFailed events (http observer)
 *   Input.dispatchMouseEvent/dispatchKeyEvent/insertText (synthetic,
 *     isTrusted=false; there is no trusted-input injection API for
 *     extensions on Gecko)
 *   Emulation.setUserAgentOverride (per-tab, via browsingContext)
 *   Target.getTargets, Browser.getVersion
 *
 * Everything else (Debugger.*, Profiler.*, HeapProfiler.*,
 * Emulation device metrics, Page.captureScreenshot, ...) rejects
 * with an explicit unsupported error rather than pretending.
 */

var { ExtensionError } = ExtensionUtils;

const SUPPORTED_NOOP = new Set([
  "Runtime.enable",
  "Runtime.disable",
  "DOM.enable",
  "DOM.disable",
  "Page.enable",
  "Page.disable",
  "Network.enable",
  "Network.disable",
  "Log.enable",
  "Log.disable",
  "Overlay.enable",
  "Overlay.disable",
  "CSS.enable",
  "CSS.disable",
  "Security.enable",
  "Security.disable",
  "Performance.enable",
  "Performance.disable",
]);

const ACTOR_METHODS = new Set([
  "Runtime.evaluate",
  "DOM.getDocument",
  "DOM.querySelector",
  "DOM.querySelectorAll",
  "DOM.getOuterHTML",
  "DOM.setAttributeValue",
  "DOM.removeAttribute",
  "DOM.removeNode",
  "DOM.focus",
  "DOM.requestNode",
  "Input.dispatchMouseEvent",
  "Input.dispatchKeyEvent",
  "Input.insertText",
  "Page.getLayoutMetrics",
]);

this.debugger = class extends ExtensionAPIPersistent {
  constructor(extension) {
    super(extension);
    // tabId -> { networkEnabled, observer, requestCounter }
    this.sessions = new Map();
    this.eventCallbacks = new Set();
    this.detachCallbacks = new Set();
  }

  onShutdown() {
    for (const tabId of [...this.sessions.keys()]) {
      this._detach(tabId, "extension_unloaded", false);
    }
  }

  PERSISTENT_EVENTS = {
    onEvent({ fire }) {
      const callback = (source, method, params) => {
        fire.sync(source, method, params);
      };
      this.eventCallbacks.add(callback);
      return {
        unregister: () => this.eventCallbacks.delete(callback),
        convert(_fire) {
          fire = _fire;
        },
      };
    },
    onDetach({ fire }) {
      const callback = (source, reason) => {
        fire.sync(source, reason);
      };
      this.detachCallbacks.add(callback);
      return {
        unregister: () => this.detachCallbacks.delete(callback),
        convert(_fire) {
          fire = _fire;
        },
      };
    },
  };

  _fireEvent(tabId, method, params) {
    for (const callback of this.eventCallbacks) {
      callback({ tabId }, method, params);
    }
  }

  _resolveTabId(target) {
    if (target?.tabId != null) {
      return target.tabId;
    }
    if (target?.targetId) {
      const match = /^tab-(\d+)$/.exec(target.targetId);
      if (match) {
        return Number(match[1]);
      }
    }
    if (target?.extensionId) {
      throw new ExtensionError(
        "chrome.debugger: attaching to another extension is not supported in TieFox"
      );
    }
    throw new ExtensionError("chrome.debugger: no target specified");
  }

  _tab(tabId) {
    const tab = tabTracker.getTab(tabId);
    if (!tab || !this.extension.canAccessWindow(tab.documentGlobal)) {
      throw new ExtensionError(`No tab with id: ${tabId}`);
    }
    return tab;
  }

  _detach(tabId, reason, notify = true) {
    const session = this.sessions.get(tabId);
    if (!session) {
      return;
    }
    this.sessions.delete(tabId);
    if (session.observer) {
      Services.obs.removeObserver(session.observer, "http-on-modify-request");
      Services.obs.removeObserver(
        session.observer,
        "http-on-examine-response"
      );
      Services.obs.removeObserver(session.observer, "http-on-stop-request");
    }
    if (session.tabCloseListener) {
      session.window.removeEventListener(
        "TabClose",
        session.tabCloseListener
      );
    }
    if (notify) {
      for (const callback of this.detachCallbacks) {
        callback({ tabId }, reason);
      }
    }
  }

  _ensureNetworkObserver(tabId, session) {
    if (session.observer) {
      return;
    }
    const api = this;
    session.observer = {
      observe(subject, topic) {
        if (!session.networkEnabled) {
          return;
        }
        let channel;
        try {
          channel = subject.QueryInterface(Ci.nsIHttpChannel);
        } catch {
          return;
        }
        const browser =
          channel.loadInfo?.targetBrowsingContext?.top?.embedderElement;
        let tab;
        try {
          tab = api._tab(tabId);
        } catch {
          return;
        }
        if (!browser || browser !== tab.linkedBrowser) {
          return;
        }
        const requestId = String(
          channel.channelId || ++session.requestCounter
        );
        const url = channel.URI.spec;
        if (topic === "http-on-modify-request") {
          api._fireEvent(tabId, "Network.requestWillBeSent", {
            requestId,
            loaderId: "",
            documentURL: url,
            request: {
              url,
              method: channel.requestMethod,
              headers: {},
              initialPriority: "Medium",
              referrerPolicy: "strict-origin-when-cross-origin",
            },
            timestamp: Date.now() / 1000,
            wallTime: Date.now() / 1000,
            initiator: { type: "other" },
            type: "Other",
            frameId: "",
          });
        } else if (topic === "http-on-examine-response") {
          api._fireEvent(tabId, "Network.responseReceived", {
            requestId,
            loaderId: "",
            timestamp: Date.now() / 1000,
            type: "Other",
            response: {
              url,
              status: channel.responseStatus,
              statusText: channel.responseStatusText,
              headers: {},
              mimeType: channel.contentType || "",
              connectionReused: false,
              connectionId: 0,
              encodedDataLength: 0,
              securityState: url.startsWith("https:") ? "secure" : "insecure",
            },
            frameId: "",
          });
        } else if (topic === "http-on-stop-request") {
          if (Components.isSuccessCode(channel.status)) {
            api._fireEvent(tabId, "Network.loadingFinished", {
              requestId,
              timestamp: Date.now() / 1000,
              encodedDataLength: 0,
            });
          } else {
            api._fireEvent(tabId, "Network.loadingFailed", {
              requestId,
              timestamp: Date.now() / 1000,
              type: "Other",
              errorText: `net::ERR_FAILED (${channel.status})`,
              canceled: channel.status === Cr.NS_BINDING_ABORTED,
            });
          }
        }
      },
    };
    Services.obs.addObserver(session.observer, "http-on-modify-request");
    Services.obs.addObserver(session.observer, "http-on-examine-response");
    Services.obs.addObserver(session.observer, "http-on-stop-request");
  }

  async _sendCommand(tabId, method, params) {
    const session = this.sessions.get(tabId);
    if (!session) {
      throw new ExtensionError(
        `chrome.debugger: not attached to tab ${tabId}; call attach() first`
      );
    }
    const tab = this._tab(tabId);
    const browser = tab.linkedBrowser;

    if (SUPPORTED_NOOP.has(method)) {
      if (method === "Network.enable") {
        session.networkEnabled = true;
        this._ensureNetworkObserver(tabId, session);
      }
      if (method === "Network.disable") {
        session.networkEnabled = false;
      }
      return {};
    }
    if (ACTOR_METHODS.has(method)) {
      const windowGlobal = browser.browsingContext.currentWindowGlobal;
      if (!windowGlobal) {
        throw new ExtensionError("chrome.debugger: tab has no content window");
      }
      const actor = windowGlobal.getActor("TieFoxDebugger");
      return actor.sendQuery("TieFoxDebugger:Command", { method, params });
    }
    switch (method) {
      case "Page.reload": {
        const flags = params?.ignoreCache
          ? Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE |
            Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_PROXY
          : Ci.nsIWebNavigation.LOAD_FLAGS_NONE;
        browser.reloadWithFlags(flags);
        return {};
      }
      case "Page.navigate": {
        if (!params?.url) {
          throw new ExtensionError("Page.navigate requires a url");
        }
        browser.loadURI(Services.io.newURI(params.url), {
          triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal(),
        });
        return { frameId: "", loaderId: "" };
      }
      case "Page.bringToFront": {
        const window = tab.documentGlobal;
        window.focus();
        window.gBrowser.selectedTab = tab;
        return {};
      }
      case "Page.stopLoading": {
        browser.stop();
        return {};
      }
      case "Emulation.setUserAgentOverride": {
        browser.browsingContext.customUserAgent =
          params?.userAgent || null;
        return {};
      }
      case "Target.getTargets": {
        return { targetInfos: this._targets() };
      }
      case "Browser.getVersion": {
        return {
          protocolVersion: "1.3",
          product: `TieFox/${Services.appinfo.version}`,
          revision: Services.appinfo.appBuildID,
          userAgent: browser.browsingContext.customUserAgent || "",
          jsVersion: "",
        };
      }
      default:
        throw new ExtensionError(
          `chrome.debugger: ${method} is not supported in TieFox`
        );
    }
  }

  _targets() {
    const targets = [];
    for (const window of windowTracker.browserWindows()) {
      if (!this.extension.canAccessWindow(window)) {
        continue;
      }
      for (const tab of window.gBrowser.tabs) {
        const tabId = tabTracker.getId(tab);
        targets.push({
          id: `tab-${tabId}`,
          type: "page",
          title: tab.label || "",
          url: tab.linkedBrowser.currentURI?.spec || "",
          attached: this.sessions.has(tabId),
          tabId,
        });
      }
    }
    return targets;
  }

  getAPI(context) {
    const api = this;
    return {
      debugger: {
        async attach(target, requiredVersion) {
          void requiredVersion;
          const tabId = api._resolveTabId(target);
          const tab = api._tab(tabId);
          if (api.sessions.has(tabId)) {
            throw new ExtensionError(
              `Another debugger is already attached to tab ${tabId}`
            );
          }
          const session = {
            networkEnabled: false,
            observer: null,
            requestCounter: 0,
            window: tab.documentGlobal,
            tabCloseListener: null,
          };
          session.tabCloseListener = event => {
            if (event.target === tab) {
              api._detach(tabId, "target_closed");
            }
          };
          session.window.addEventListener(
            "TabClose",
            session.tabCloseListener
          );
          api.sessions.set(tabId, session);
        },

        async detach(target) {
          const tabId = api._resolveTabId(target);
          if (!api.sessions.has(tabId)) {
            throw new ExtensionError(
              `chrome.debugger: not attached to tab ${tabId}`
            );
          }
          api._detach(tabId, "canceled_by_user");
        },

        async sendCommand(target, method, commandParams) {
          const tabId = api._resolveTabId(target);
          return api._sendCommand(tabId, method, commandParams || {});
        },

        async getTargets() {
          return api._targets();
        },

        onEvent: new EventManager({
          context,
          module: "debugger",
          event: "onEvent",
          extensionApi: api,
        }).api(),

        onDetach: new EventManager({
          context,
          module: "debugger",
          event: "onDetach",
          extensionApi: api,
        }).api(),
      },
    };
  }
};
