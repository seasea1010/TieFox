"use strict";
// If this logs an error about tiefoxSpecial being undefined, the
// extension is installed but not (yet) granted special-frame consent.
browser.tiefoxSpecial
  .getInfo()
  .then(info => console.log("[tiefoxSpecial sample]", info))
  .catch(e => console.error("[tiefoxSpecial sample] not privileged?", e));
