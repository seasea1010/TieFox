/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Parent side is intentionally empty: ext-debugger.js drives the
// child actor directly via WindowGlobalParent.getActor().sendQuery().
export class TieFoxDebuggerParent extends JSWindowActorParent {}
