/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * Content side of chrome.debugger support. The parent-side API
 * (browser/components/extensions/parent/ext-debugger.js) translates
 * Chrome DevTools Protocol commands into queries to this actor.
 * Evaluation runs with the content window's principal, exactly like
 * Runtime.evaluate in Chrome: it can see page globals, and page CSP
 * does not block it because the call originates from privileged
 * browser code, not from page script.
 */

export class TieFoxDebuggerChild extends JSWindowActorChild {
  actorCreated() {
    this._nodes = new Map();
    this._nextNodeId = 1;
  }

  _nodeId(node) {
    for (const [id, existing] of this._nodes) {
      if (existing === node) {
        return id;
      }
    }
    const id = this._nextNodeId++;
    this._nodes.set(id, node);
    return id;
  }

  _describeNode(node) {
    const description = {
      nodeId: this._nodeId(node),
      backendNodeId: this._nodeId(node),
      nodeType: node.nodeType,
      nodeName: node.nodeName,
      localName: node.localName || "",
      nodeValue: node.nodeValue || "",
      childNodeCount: node.childNodes?.length || 0,
    };
    if (node.nodeType === 9) {
      description.documentURL = node.URL;
      description.baseURL = node.baseURI;
    }
    if (node.attributes) {
      description.attributes = [];
      for (const attr of node.attributes) {
        description.attributes.push(attr.name, attr.value);
      }
    }
    return description;
  }

  async receiveMessage(message) {
    const { method, params } = message.data || {};
    const window = this.contentWindow;
    const document = window.document;
    switch (method) {
      case "Runtime.evaluate": {
        try {
          let value = window.eval(params.expression);
          if (params.awaitPromise && value && typeof value.then === "function") {
            value = await value;
          }
          return {
            result: this._remoteObject(value, params.returnByValue),
          };
        } catch (e) {
          return {
            result: { type: "object", subtype: "error", description: String(e) },
            exceptionDetails: {
              exceptionId: 1,
              text: "Uncaught",
              lineNumber: 0,
              columnNumber: 0,
              exception: {
                type: "object",
                subtype: "error",
                description: e.stack || String(e),
              },
            },
          };
        }
      }
      case "DOM.getDocument": {
        const root = this._describeNode(document);
        if (params?.depth !== 0 && document.documentElement) {
          root.children = [this._describeNode(document.documentElement)];
        }
        return { root };
      }
      case "DOM.querySelector": {
        const parent = this._nodes.get(params.nodeId) || document;
        const found = parent.querySelector(params.selector);
        return { nodeId: found ? this._nodeId(found) : 0 };
      }
      case "DOM.querySelectorAll": {
        const parent = this._nodes.get(params.nodeId) || document;
        return {
          nodeIds: [...parent.querySelectorAll(params.selector)].map(node =>
            this._nodeId(node)
          ),
        };
      }
      case "DOM.getOuterHTML": {
        const node = this._nodes.get(params.nodeId);
        if (!node) {
          throw new Error(`No node with id ${params.nodeId}`);
        }
        return { outerHTML: node.outerHTML ?? node.textContent ?? "" };
      }
      case "DOM.setAttributeValue": {
        const node = this._nodes.get(params.nodeId);
        node?.setAttribute(params.name, params.value);
        return {};
      }
      case "DOM.removeAttribute": {
        const node = this._nodes.get(params.nodeId);
        node?.removeAttribute(params.name);
        return {};
      }
      case "DOM.removeNode": {
        const node = this._nodes.get(params.nodeId);
        node?.remove();
        this._nodes.delete(params.nodeId);
        return {};
      }
      case "DOM.focus": {
        const node = this._nodes.get(params.nodeId);
        node?.focus?.();
        return {};
      }
      case "DOM.requestNode": {
        // objectId support is limited to nodes we have described.
        const nodeId = Number(params.objectId);
        return { nodeId: this._nodes.has(nodeId) ? nodeId : 0 };
      }
      case "Input.dispatchMouseEvent": {
        const typeMap = {
          mousePressed: "mousedown",
          mouseReleased: "mouseup",
          mouseMoved: "mousemove",
          mouseWheel: "wheel",
        };
        const type = typeMap[params.type] || params.type;
        const target =
          document.elementFromPoint(params.x, params.y) || document.body;
        const event = new window.MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: params.x,
          clientY: params.y,
          button: { left: 0, middle: 1, right: 2 }[params.button] ?? 0,
          buttons: params.buttons || 0,
          clickCount: params.clickCount || 0,
        });
        target.dispatchEvent(event);
        if (params.type === "mousePressed") {
          target.dispatchEvent(
            new window.MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              clientX: params.x,
              clientY: params.y,
            })
          );
        }
        return {};
      }
      case "Input.dispatchKeyEvent": {
        const type =
          params.type === "keyDown" || params.type === "rawKeyDown"
            ? "keydown"
            : params.type === "keyUp"
              ? "keyup"
              : "keypress";
        const target = document.activeElement || document.body;
        target.dispatchEvent(
          new window.KeyboardEvent(type, {
            bubbles: true,
            cancelable: true,
            key: params.key || params.text || "",
            code: params.code || "",
            text: params.text || "",
          })
        );
        if (params.text && target.value !== undefined) {
          target.value += params.text;
          target.dispatchEvent(
            new window.InputEvent("input", { bubbles: true })
          );
        }
        return {};
      }
      case "Input.insertText": {
        const target = document.activeElement;
        if (target && target.value !== undefined) {
          target.value += params.text;
          target.dispatchEvent(
            new window.InputEvent("input", { bubbles: true })
          );
        }
        return {};
      }
      case "Page.getLayoutMetrics": {
        return {
          layoutViewport: {
            pageX: window.scrollX,
            pageY: window.scrollY,
            clientWidth: window.innerWidth,
            clientHeight: window.innerHeight,
          },
          visualViewport: {
            offsetX: 0,
            offsetY: 0,
            pageX: window.scrollX,
            pageY: window.scrollY,
            clientWidth: window.innerWidth,
            clientHeight: window.innerHeight,
            scale: window.devicePixelRatio || 1,
            zoom: 1,
          },
          contentSize: {
            x: 0,
            y: 0,
            width: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
          },
        };
      }
      default:
        throw new Error(
          `chrome.debugger: ${method} is not supported in TieFox`
        );
    }
  }

  _remoteObject(value, returnByValue) {
    if (value === undefined) {
      return { type: "undefined" };
    }
    if (value === null) {
      return { type: "object", subtype: "null", value: null };
    }
    const type = typeof value;
    if (type === "string" || type === "boolean" || type === "number") {
      return { type, value, description: String(value) };
    }
    if (type === "function") {
      return { type, description: String(value).slice(0, 200) };
    }
    if (returnByValue) {
      try {
        return {
          type: "object",
          value: JSON.parse(JSON.stringify(value)),
        };
      } catch {
        // Fall through to description-only.
      }
    }
    return {
      type: "object",
      subtype: Array.isArray(value) ? "array" : undefined,
      className: value.constructor?.name || "Object",
      description: Object.prototype.toString.call(value),
    };
  }
}
