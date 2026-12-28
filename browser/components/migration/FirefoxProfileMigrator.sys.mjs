/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * Migrates from a Firefox profile in a lossy manner in order to clean up a
 * user's profile.  Data is only migrated where the benefits outweigh the
 * potential problems caused by importing undesired/invalid configurations
 * from the source profile.
 */

import { MigrationUtils } from "resource:///modules/MigrationUtils.sys.mjs";

import { MigratorBase } from "resource:///modules/MigratorBase.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  FormHistory: "resource://gre/modules/FormHistory.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PlacesBackups: "resource://gre/modules/PlacesBackups.sys.mjs",
  ProfileAge: "resource://gre/modules/ProfileAge.sys.mjs",
  SessionMigration: "resource:///modules/sessionstore/SessionMigration.sys.mjs",
});


// ---------------------------------------------------------------------------
// TieFox: importing from a real Firefox profile or an old TieFox
// profile (different install location => different dedicated
// profile). Upstream, this migrator only enumerates profiles from
// this application's own profiles.ini and only runs at startup
// (profile refresh), so neither source could ever be imported from
// the welcome screen or about:preferences.
// ---------------------------------------------------------------------------

function tiefoxCurrentProfilePath() {
  return (
    MigrationUtils.profileStartup?.directory?.path || PathUtils.profileDir
  );
}

function tiefoxParseProfilesIni(text, rootPath) {
  let profiles = [];
  let section = null;
  let flush = () => {
    if (section?.Path) {
      let path =
        section.IsRelative === "0"
          ? section.Path
          : PathUtils.join(rootPath, ...section.Path.split(/[\\/]/));
      profiles.push({ name: section.Name || "default", path });
    }
    section = null;
  };
  for (let line of String(text || "").split(/\r?\n/)) {
    let header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      flush();
      section = /^Profile\d+$/i.test(header[1]) ? {} : null;
      continue;
    }
    if (section) {
      let kv = line.match(/^\s*([^=]+?)\s*=\s*(.*)\s*$/);
      if (kv) {
        section[kv[1]] = kv[2];
      }
    }
  }
  flush();
  return profiles;
}

function tiefoxExternalFirefoxRoots() {
  let roots = [];
  let os = Services.appinfo.OS;
  if (os === "WINNT") {
    let appData = Services.env.get("APPDATA");
    if (appData) {
      roots.push(PathUtils.join(appData, "Mozilla", "Firefox"));
    }
  } else if (os === "Darwin") {
    let home = Services.env.get("HOME");
    if (home) {
      roots.push(
        PathUtils.join(home, "Library", "Application Support", "Firefox")
      );
    }
  } else {
    let home = Services.env.get("HOME");
    if (home) {
      roots.push(PathUtils.join(home, ".mozilla", "firefox"));
      roots.push(
        PathUtils.join(
          home,
          "snap",
          "firefox",
          "common",
          ".mozilla",
          "firefox"
        )
      );
      roots.push(
        PathUtils.join(
          home,
          ".var",
          "app",
          "org.mozilla.firefox",
          ".mozilla",
          "firefox"
        )
      );
    }
  }
  return roots;
}

// Read one user_pref value out of a raw prefs.js without evaluating
// it. Returns undefined when absent.
function tiefoxOldPrefValue(rawPrefs, name) {
  if (!rawPrefs) {
    return undefined;
  }
  let escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let match = rawPrefs.match(
    new RegExp(
      '^user_pref\\("' + escaped + '",\\s*(true|false|-?\\d+|"(?:[^"\\\\]|\\\\.)*")\\s*\\);',
      "m"
    )
  );
  if (!match) {
    return undefined;
  }
  let raw = match[1];
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return parseInt(raw, 10);
}

function tiefoxParseOriginAttributes(suffix) {
  let attrs = {};
  if (!suffix || !suffix.startsWith("^")) {
    return attrs;
  }
  for (let part of suffix.slice(1).split("&")) {
    let eq = part.indexOf("=");
    if (eq < 0) {
      continue;
    }
    let key = part.slice(0, eq);
    let value = part.slice(eq + 1);
    try {
      value = decodeURIComponent(value);
    } catch {}
    if (key === "userContextId" || key === "privateBrowsingId") {
      value = parseInt(value, 10) || 0;
    }
    attrs[key] = value;
  }
  return attrs;
}

/**
 * Firefox profile migrator. Currently, this class only does "pave over"
 * migrations, where various parts of an old profile overwrite a new
 * profile. This is distinct from other migrators which attempt to import
 * old profile data into the existing profile.
 *
 * This migrator is what powers the "Profile Refresh" mechanism.
 */
export class FirefoxProfileMigrator extends MigratorBase {
  static get key() {
    return "firefox";
  }

  static get displayNameL10nID() {
    return "migration-wizard-migrator-display-name-firefox";
  }

  static get brandImage() {
    return "chrome://branding/content/icon128.png";
  }

  /**
   * Return a map of all migratable Firefox profiles.
   *
   * Subclasses can override this to provide profiles from different sources
   * (e.g. selectable profiles instead of toolkit profiles).
   *
   * @returns {Promise<Map<string, object>>} A map keyed by absolute profile path, where
   *   each value is an object with the following properties:
   *   - {string} id - The absolute profile path (same as the key).
   *   - {string} name - The display name of the profile.
   *   - {nsIFile} rootDir - The root directory of the profile.
   */
  async getAllProfiles() {
    let allProfiles = new Map();
    let currentPath = tiefoxCurrentProfilePath();
    let addProfile = (name, rootDir) => {
      let path = rootDir.path;
      if (
        path !== currentPath &&
        rootDir.exists() &&
        rootDir.isReadable() &&
        !allProfiles.has(path)
      ) {
        allProfiles.set(path, { id: path, name, rootDir });
      }
    };
    // This application's own profiles: old TieFox profiles left
    // behind when the install location (and therefore the
    // dedicated profile) changed.
    let profileService = Cc[
      "@mozilla.org/toolkit/profile-service;1"
    ].getService(Ci.nsIToolkitProfileService);
    for (let profile of profileService.profiles) {
      addProfile(profile.name, profile.rootDir);
    }
    // Real Firefox profiles, from Firefox's own profiles.ini.
    // Upstream never looks there because upstream *is* Firefox.
    for (let root of tiefoxExternalFirefoxRoots()) {
      try {
        let iniPath = PathUtils.join(root, "profiles.ini");
        if (!(await IOUtils.exists(iniPath))) {
          continue;
        }
        let text = await IOUtils.readUTF8(iniPath);
        for (let { name, path } of tiefoxParseProfilesIni(text, root)) {
          let rootDir = Cc["@mozilla.org/file/local;1"].createInstance(
            Ci.nsIFile
          );
          rootDir.initWithPath(path);
          // Skip empty shell profiles with nothing to import.
          if (
            rootDir.exists() &&
            (this._getFileObject(rootDir, "places.sqlite") ||
              this._getFileObject(rootDir, "prefs.js"))
          ) {
            addProfile("Firefox: " + name, rootDir);
          }
        }
      } catch (ex) {
        console.error("TieFox: could not list Firefox profiles", root, ex);
      }
    }
    return allProfiles;
  }

  async getSourceProfiles() {
    let sorter = (a, b) => {
      return a.name
        .toLocaleLowerCase()
        .localeCompare(b.name.toLocaleLowerCase());
    };

    let profiles = await this.getAllProfiles();

    return [...profiles.values()]
      .map(p => ({
        id: p.id,
        name: p.name,
      }))
      .sort(sorter);
  }

  _getFileObject(dir, fileName) {
    let file = dir.clone();
    file.append(fileName);

    // File resources are monolithic.  We don't make partial copies since
    // they are not expected to work alone. Return null to avoid trying to
    // copy non-existing files.
    return file.exists() ? file : null;
  }

  /**
   * Gets the source profile directory for an object representing a profile.
   *
   * @param {object} aProfile An object containing an "id".
   *   The id must be an absolute path string to the source profile directory.
   * @returns {nsIFile} The directory of the source profile
   */
  async getSourceProfileDir(aProfile) {
    let sourceProfileDir = Cc["@mozilla.org/file/local;1"].createInstance(
      Ci.nsIFile
    );
    sourceProfileDir.initWithPath(aProfile.id);

    return sourceProfileDir;
  }

  async getResources(aProfile) {
    let sourceProfileDir = await this.getSourceProfileDir(aProfile);
    if (
      !sourceProfileDir ||
      !sourceProfileDir.exists() ||
      !sourceProfileDir.isReadable()
    ) {
      return null;
    }

    if (!MigrationUtils.isStartupMigration) {
      // Welcome screen / about:preferences: import into the
      // running profile through the normal APIs.
      if (sourceProfileDir.path === PathUtils.profileDir) {
        return null;
      }
      return this.getLiveResourcesInternal(sourceProfileDir);
    }
    // Startup migration (profile refresh): pave-over into the
    // fresh profile, which is only reachable through profileStartup.
    let currentProfileDir = MigrationUtils.profileStartup.directory;

    // Surely data cannot be imported from the current profile.
    if (sourceProfileDir.equals(currentProfileDir)) {
      return null;
    }

    return this.getResourcesInternal(sourceProfileDir, currentProfileDir);
  }

  getLastUsedDate() {
    // We always pretend we're really old, so that we don't mess
    // up the determination of which browser is the most 'recent'
    // to import from.
    return Promise.resolve(new Date(0));
  }

  /**
   * An internal function specific to FirefoxProfileMigrator that gets the
   * resources from the sourceProfileDir and copies the resources into
   * currentProfileDir when the migration resources are invoked.
   *
   * @param {nsIFile} sourceProfileDir The profile we are migrating from
   * @param {nsIFile} currentProfileDir The profile we are migrating into
   * @returns {Array<object>} An array of "migration resources" objects for the
   * sourceProfileDir to migrate into the currentProfileDir
   */

  // Live (non-startup) import from a Firefox / old TieFox profile.
  // The startup path pave-overs whole database files into a fresh
  // profile; that cannot be done into the running profile (the
  // files are open), so here bookmarks/history/cookies/form data
  // are read from the source databases and inserted through the
  // normal APIs. Passwords are not offered: logins.json is
  // encrypted with the source profile's key4.db and cannot be
  // decrypted into this profile; Sync or a CSV export is the way.
  // Extensions and settings are likewise not copied live.
  getLiveResourcesInternal(sourceProfileDir) {
    let types = MigrationUtils.resourceTypes;
    let sourcePath = sourceProfileDir.path;
    let resources = [];

    let placesPath = PathUtils.join(sourcePath, "places.sqlite");
    if (this._getFileObject(sourceProfileDir, "places.sqlite")) {
      resources.push({
        name: "tiefox-live-bookmarks",
        type: types.BOOKMARKS,
        migrate: async aCallback => {
          try {
            let rows = await MigrationUtils.getRowsFromDBWithoutLocks(
              placesPath,
              "Firefox bookmarks",
              "SELECT b.id, b.type, b.parent, b.position, b.title, " +
                "b.guid, p.url FROM moz_bookmarks b " +
                "LEFT JOIN moz_places p ON p.id = b.fk " +
                "ORDER BY b.parent, b.position"
            );
            let byId = new Map();
            let children = new Map();
            for (let row of rows) {
              let node = {
                id: row.getResultByName("id"),
                type: row.getResultByName("type"),
                parent: row.getResultByName("parent"),
                title: row.getResultByName("title") || "",
                guid: row.getResultByName("guid") || "",
                url: row.getResultByName("url") || "",
              };
              byId.set(node.id, node);
              if (!children.has(node.parent)) {
                children.set(node.parent, []);
              }
              children.get(node.parent).push(node);
            }
            let convert = (node, seen) => {
              if (seen.has(node.id)) {
                return null;
              }
              seen.add(node.id);
              if (node.type === 2) {
                let kids = (children.get(node.id) || [])
                  .map(child => convert(child, seen))
                  .filter(Boolean);
                return {
                  type: lazy.PlacesUtils.bookmarks.TYPE_FOLDER,
                  title: node.title,
                  children: kids,
                };
              }
              if (node.type === 3) {
                return {
                  type: lazy.PlacesUtils.bookmarks.TYPE_SEPARATOR,
                };
              }
              if (node.type === 1 && node.url && !node.url.startsWith("place:")) {
                return { url: node.url, title: node.title };
              }
              return null;
            };
            let roots = {
              "toolbar_____": lazy.PlacesUtils.bookmarks.toolbarGuid,
              "menu________": lazy.PlacesUtils.bookmarks.menuGuid,
              "unfiled_____": lazy.PlacesUtils.bookmarks.unfiledGuid,
              "mobile______": lazy.PlacesUtils.bookmarks.unfiledGuid,
            };
            let imported = 0;
            for (let node of byId.values()) {
              let parentGuid = roots[node.guid];
              if (!parentGuid) {
                continue;
              }
              let items = (children.get(node.id) || [])
                .map(child => convert(child, new Set()))
                .filter(Boolean);
              if (items.length) {
                await MigrationUtils.insertManyBookmarksWrapper(
                  items,
                  parentGuid
                );
                imported += items.length;
              }
            }
            if (!imported) {
              // No recognisable roots (very old profile): take every
              // bookmark flat into Other Bookmarks rather than
              // reporting success with nothing imported.
              let items = [...byId.values()]
                .filter(
                  n => n.type === 1 && n.url && !n.url.startsWith("place:")
                )
                .map(n => ({ url: n.url, title: n.title }));
              if (items.length) {
                await MigrationUtils.insertManyBookmarksWrapper(
                  items,
                  lazy.PlacesUtils.bookmarks.unfiledGuid
                );
              }
            }
            aCallback(true);
          } catch (ex) {
            console.error("TieFox live bookmark import failed", ex);
            aCallback(false);
          }
        },
      });
      resources.push({
        name: "tiefox-live-history",
        type: types.HISTORY,
        migrate: async aCallback => {
          try {
            let maxAgeUsec =
              (Date.now() - MigrationUtils.HISTORY_MAX_AGE_IN_MILLISECONDS) *
              1000;
            let rows = await MigrationUtils.getRowsFromDBWithoutLocks(
              placesPath,
              "Firefox history",
              "SELECT url, title, last_visit_date FROM moz_places " +
                "WHERE visit_count > 0 AND hidden = 0 AND " +
                "last_visit_date > " +
                Math.floor(maxAgeUsec) +
                " ORDER BY last_visit_date DESC LIMIT 10000"
            );
            let pageInfos = [];
            for (let row of rows) {
              try {
                pageInfos.push({
                  title: row.getResultByName("title") || "",
                  url: new URL(row.getResultByName("url")),
                  visits: [
                    {
                      transition:
                        lazy.PlacesUtils.history.TRANSITIONS.LINK,
                      date: new Date(
                        Math.floor(row.getResultByName("last_visit_date") / 1000)
                      ),
                    },
                  ],
                });
              } catch {}
            }
            if (pageInfos.length) {
              await MigrationUtils.insertVisitsWrapper(pageInfos);
            }
            aCallback(true);
          } catch (ex) {
            console.error("TieFox live history import failed", ex);
            aCallback(false);
          }
        },
      });
    }

    let cookiesPath = PathUtils.join(sourcePath, "cookies.sqlite");
    if (this._getFileObject(sourceProfileDir, "cookies.sqlite")) {
      resources.push({
        name: "tiefox-live-cookies",
        type: types.COOKIES,
        migrate: async aCallback => {
          try {
            let rows = await MigrationUtils.getRowsFromDBWithoutLocks(
              cookiesPath,
              "Firefox cookies",
              "SELECT name, value, host, path, expiry, isSecure, " +
                "isHttpOnly, sameSite, schemeMap, originAttributes, " +
                "isPartitionedAttribute FROM moz_cookies"
            );
            let nowSec = Math.floor(Date.now() / 1000);
            for (let row of rows) {
              try {
                let expirySec = row.getResultByName("expiry") || 0;
                if (expirySec && expirySec < nowSec) {
                  continue;
                }
                let attrs = tiefoxParseOriginAttributes(
                  row.getResultByName("originAttributes") || ""
                );
                if (attrs.privateBrowsingId) {
                  continue;
                }
                Services.cookies.add(
                  row.getResultByName("host"),
                  row.getResultByName("path") || "/",
                  row.getResultByName("name"),
                  row.getResultByName("value") || "",
                  !!row.getResultByName("isSecure"),
                  !!row.getResultByName("isHttpOnly"),
                  !expirySec,
                  expirySec ? expirySec * 1000 : Date.now() + 86400000,
                  attrs,
                  row.getResultByName("sameSite") || 0,
                  row.getResultByName("schemeMap") || 0,
                  !!row.getResultByName("isPartitionedAttribute")
                );
              } catch {}
            }
            aCallback(true);
          } catch (ex) {
            console.error("TieFox live cookie import failed", ex);
            aCallback(false);
          }
        },
      });
    }

    let formPath = PathUtils.join(sourcePath, "formhistory.sqlite");
    if (this._getFileObject(sourceProfileDir, "formhistory.sqlite")) {
      resources.push({
        name: "tiefox-live-formdata",
        type: types.FORMDATA,
        migrate: async aCallback => {
          try {
            let rows = await MigrationUtils.getRowsFromDBWithoutLocks(
              formPath,
              "Firefox form history",
              "SELECT fieldname, value, timesUsed, firstUsed, " +
                "lastUsed FROM moz_formhistory"
            );
            let addOps = [];
            for (let row of rows) {
              let fieldname = row.getResultByName("fieldname");
              let value = row.getResultByName("value");
              if (fieldname && value) {
                addOps.push({
                  op: "add",
                  fieldname,
                  value,
                  timesUsed: row.getResultByName("timesUsed") || 1,
                  // moz_formhistory timestamps are microseconds.
                  firstUsed: Math.floor(
                    (row.getResultByName("firstUsed") || 0) / 1000
                  ),
                  lastUsed: Math.floor(
                    (row.getResultByName("lastUsed") || 0) / 1000
                  ),
                });
              }
            }
            if (addOps.length) {
              await lazy.FormHistory.update(addOps);
            }
            aCallback(true);
          } catch (ex) {
            console.error("TieFox live form data import failed", ex);
            aCallback(false);
          }
        },
      });
    }

    return resources;
  }

  getResourcesInternal(sourceProfileDir, currentProfileDir) {
    let getFileResource = (aMigrationType, aFileNames) => {
      let files = [];
      for (let fileName of aFileNames) {
        let file = this._getFileObject(sourceProfileDir, fileName);
        if (file) {
          files.push(file);
        }
      }
      if (!files.length) {
        return null;
      }
      return {
        type: aMigrationType,
        migrate(aCallback) {
          for (let file of files) {
            file.copyTo(currentProfileDir, "");
          }
          aCallback(true);
        },
      };
    };

    let _oldRawPrefsMemoized = null;
    async function readOldPrefs() {
      if (!_oldRawPrefsMemoized) {
        let prefsPath = PathUtils.join(sourceProfileDir.path, "prefs.js");
        if (await IOUtils.exists(prefsPath)) {
          _oldRawPrefsMemoized = await IOUtils.readUTF8(prefsPath, {
            encoding: "utf-8",
          });
        }
      }

      return _oldRawPrefsMemoized;
    }

    function savePrefs() {
      // If we've used the pref service to write prefs for the new profile, it's too
      // early in startup for the service to have a profile directory, so we have to
      // manually tell it where to save the prefs file.
      let newPrefsFile = currentProfileDir.clone();
      newPrefsFile.append("prefs.js");
      Services.prefs.savePrefFile(newPrefsFile);
    }

    function configureHomepage(resetSession) {
      // We just refreshed the profile, so don't show the profile reset prompt
      // on the homepage.
      Services.prefs.setBoolPref("browser.disableResetPrompt", true);
      if (resetSession) {
        // We're resetting the user's session, not creating a new one. Set the
        // homepage_override prefs so that the browser doesn't override our
        // session with an unwanted homepage.
        let buildID = Services.appinfo.platformBuildID;
        let mstone = Services.appinfo.platformVersion;
        Services.prefs.setCharPref(
          "browser.startup.homepage_override.mstone",
          mstone
        );
        Services.prefs.setCharPref(
          "browser.startup.homepage_override.buildID",
          buildID
        );
      }
    }

    let types = MigrationUtils.resourceTypes;
    let places = getFileResource(types.HISTORY, [
      "places.sqlite",
      "places.sqlite-wal",
    ]);
    let favicons = getFileResource(types.HISTORY, [
      "favicons.sqlite",
      "favicons.sqlite-wal",
    ]);
    let cookies = getFileResource(types.COOKIES, [
      "cookies.sqlite",
      "cookies.sqlite-wal",
    ]);
    let passwords = getFileResource(types.PASSWORDS, [
      "logins.json",
      "key3.db",
      "key4.db",
    ]);
    let formData = getFileResource(types.FORMDATA, [
      "formhistory.sqlite",
      "autofill-profiles.json",
    ]);
    let bookmarksBackups = getFileResource(types.OTHERDATA, [
      lazy.PlacesBackups.profileRelativeFolderPath,
    ]);
    let dictionary = getFileResource(types.OTHERDATA, ["persdict.dat"]);

    // Determine if we want to restore the previous session or start a new one
    const NEW_SESSION = "0";
    const RESTORE_SESSION = "1";
    let resetSession = Services.env.get("MOZ_RESET_PROFILE_SESSION");
    Services.env.set("MOZ_RESET_PROFILE_SESSION", "");

    let session;
    if (resetSession === RESTORE_SESSION) {
      // We only want to restore the previous firefox session if the profile
      // refresh was triggered by the user, such as through about:support. In
      // these cases, MOZ_RESET_PROFILE_SESSION is set to restore, signaling
      // that session data migration is required.
      let sessionCheckpoints = this._getFileObject(
        sourceProfileDir,
        "sessionCheckpoints.json"
      );
      let sessionFile = this._getFileObject(
        sourceProfileDir,
        "sessionstore.jsonlz4"
      );
      if (sessionFile) {
        session = {
          type: types.SESSION,
          migrate: async aCallback => {
            // Restoring a session loads pages immediately. Without
            // a recorded TieFox consent in the source profile that
            // would bypass the welcome consent gate, so skip it;
            // the user can reopen tabs after consenting.
            let rawPrefs = await readOldPrefs();
            if (
              !(tiefoxOldPrefValue(rawPrefs, "tiefox.consent.version") >= 1)
            ) {
              console.warn(
                "TieFox: not restoring session from a profile " +
                  "without recorded consent"
              );
              aCallback(true);
              return;
            }
            try {
              sessionCheckpoints?.copyTo(
                currentProfileDir,
                "sessionCheckpoints.json"
              );
            } catch (ex) {
              console.error("TieFox session checkpoint copy failed", ex);
              aCallback(false);
              return;
            }
            let newSessionFile = currentProfileDir.clone();
            newSessionFile.append("sessionstore.jsonlz4");
            let migrationPromise = lazy.SessionMigration.migrate(
              sessionFile.path,
              newSessionFile.path
            );
            migrationPromise.then(
              function () {
                // Force the browser to one-off resume the session that we give it:
                Services.prefs.setBoolPref(
                  "browser.sessionstore.resume_session_once",
                  true
                );
                configureHomepage(true);
                savePrefs();
                aCallback(true);
              },
              function () {
                aCallback(false);
              }
            );
          },
        };
      }
    } else if (resetSession === NEW_SESSION) {
      // If this is first startup and the profile refresh was triggered via the
      // command line, such as through the stub installer, we do not restore the
      // previous session.
      configureHomepage();
      savePrefs();
    }

    // TieFox consent carry-over: a refresh of a TieFox profile
    // that already consented keeps that decision (and the prefs
    // derived from it) instead of silently re-enabling services
    // in a profile with no consent record. A source profile with
    // no TieFox consent (real Firefox, or never consented) carries
    // nothing over and the welcome gate decides from scratch.
    let tiefoxConsent = {
      name: "tiefox-consent",
      type: types.OTHERDATA,
      migrate: async aCallback => {
        try {
          let rawPrefs = await readOldPrefs();
          if (
            !(tiefoxOldPrefValue(rawPrefs, "tiefox.consent.version") >= 1)
          ) {
            aCallback(true);
            return;
          }
          const BOOL_PREFS = [
            "tiefox.consent.securityLists",
            "tiefox.consent.updates",
            "tiefox.consent.searchSuggest",
            "tiefox.consent.widevine",
            "tiefox.consent.crashReports",
            "tiefox.welcome.completed",
            "extensions.update.enabled",
            "extensions.systemAddon.update.enabled",
            "extensions.getAddons.cache.enabled",
            "app.update.langpack.enabled",
            "browser.search.suggest.enabled",
            "browser.urlbar.suggest.searches",
            "media.eme.enabled",
            "media.gmp-provider.enabled",
            "media.gmp-manager.updateEnabled",
            "browser.safebrowsing.malware.enabled",
            "browser.safebrowsing.phishing.enabled",
          ];
          const INT_PREFS = [
            "tiefox.consent.version",
            "security.OCSP.enabled",
            "services.settings.poll_interval",
          ];
          const STRING_PREFS = [
            "tiefox.sync.choice",
            "services.settings.server",
          ];
          for (let pref of BOOL_PREFS) {
            let value = tiefoxOldPrefValue(rawPrefs, pref);
            if (typeof value === "boolean") {
              Services.prefs.setBoolPref(pref, value);
            }
          }
          for (let pref of INT_PREFS) {
            let value = tiefoxOldPrefValue(rawPrefs, pref);
            if (typeof value === "number") {
              Services.prefs.setIntPref(pref, value);
            }
          }
          for (let pref of STRING_PREFS) {
            let value = tiefoxOldPrefValue(rawPrefs, pref);
            if (typeof value === "string") {
              Services.prefs.setStringPref(pref, value);
            }
          }
          savePrefs();
        } catch (ex) {
          console.error("TieFox consent carry-over failed", ex);
          aCallback(false);
          return;
        }
        aCallback(true);
      },
    };

    // Sync/FxA related data
    let sync = {
      name: "sync", // name is used only by tests.
      type: types.OTHERDATA,
      migrate: async aCallback => {
        // Never resurrect a signed-in Sync account into a profile
        // with no recorded TieFox consent / Sync choice: Sync
        // would connect (and could overwrite privacy prefs)
        // before the welcome gate. The user signs in explicitly
        // from the welcome Sync step instead.
        {
          let rawPrefs = await readOldPrefs();
          let consented =
            tiefoxOldPrefValue(rawPrefs, "tiefox.consent.version") >= 1;
          let choseSync =
            tiefoxOldPrefValue(rawPrefs, "tiefox.sync.choice") ===
            "firefox";
          if (!consented || !choseSync) {
            console.warn(
              "TieFox: not migrating Sync account " +
                "(no recorded consent/Sync choice in source profile)"
            );
            aCallback(true);
            return;
          }
        }
        // Try and parse a signedInUser.json file from the source directory and
        // if we can, copy it to the new profile and set sync's username pref
        // (which acts as a de-facto flag to indicate if sync is configured)
        try {
          let oldPath = PathUtils.join(
            sourceProfileDir.path,
            "signedInUser.json"
          );
          let exists = await IOUtils.exists(oldPath);
          if (exists) {
            let data = await IOUtils.readJSON(oldPath);
            if (data && data.accountData && data.accountData.email) {
              let username = data.accountData.email;
              // copy the file itself.
              await IOUtils.copy(
                oldPath,
                PathUtils.join(currentProfileDir.path, "signedInUser.json")
              );
              // Now we need to know whether Sync is actually configured for this
              // user. The only way we know is by looking at the prefs file from
              // the old profile. We avoid trying to do a full parse of the prefs
              // file and even avoid parsing the single string value we care
              // about.
              let oldRawPrefs = await readOldPrefs();
              if (/^user_pref\("services\.sync\.username"/m.test(oldRawPrefs)) {
                // sync's configured in the source profile - ensure it is in the
                // new profile too.
                // Write it to prefs.js and flush the file.
                Services.prefs.setStringPref(
                  "services.sync.username",
                  username
                );
                savePrefs();
              }
            }
          }
        } catch (ex) {
          aCallback(false);
          return;
        }
        aCallback(true);
      },
    };

    // Telemetry related migrations.
    let times = {
      name: "times", // name is used only by tests.
      type: types.OTHERDATA,
      migrate: aCallback => {
        let file = this._getFileObject(sourceProfileDir, "times.json");
        if (file) {
          file.copyTo(currentProfileDir, "");
        }
        // And record the fact a migration (ie, a reset) happened.
        let recordMigration = async () => {
          try {
            let profileTimes = await lazy.ProfileAge(currentProfileDir.path);
            await profileTimes.recordProfileReset();
            aCallback(true);
          } catch (e) {
            aCallback(false);
          }
        };

        recordMigration();
      },
    };
    let telemetry = {
      name: "telemetry", // name is used only by tests...
      type: types.OTHERDATA,
      migrate: async aCallback => {
        let createSubDir = name => {
          let dir = currentProfileDir.clone();
          dir.append(name);
          dir.create(Ci.nsIFile.DIRECTORY_TYPE, lazy.FileUtils.PERMS_DIRECTORY);
          return dir;
        };

        // If the 'datareporting' directory exists we migrate files from it.
        let dataReportingDir = this._getFileObject(
          sourceProfileDir,
          "datareporting"
        );
        if (dataReportingDir && dataReportingDir.isDirectory()) {
          // Copy only specific files.
          let toCopy = ["state.json", "session-state.json"];

          let dest = createSubDir("datareporting");
          let enumerator = dataReportingDir.directoryEntries;
          while (enumerator.hasMoreElements()) {
            let file = enumerator.nextFile;
            if (file.isDirectory() || !toCopy.includes(file.leafName)) {
              continue;
            }
            file.copyTo(dest, "");
          }
        }

        try {
          let oldRawPrefs = await readOldPrefs();
          let writePrefs = false;
          const PREFS = ["bookmarks", "csvpasswords", "history", "passwords"];

          for (let pref of PREFS) {
            let fullPref = `browser\.migrate\.interactions\.${pref}`;
            let regex = new RegExp('^user_pref\\("' + fullPref, "m");
            if (regex.test(oldRawPrefs)) {
              Services.prefs.setBoolPref(fullPref, true);
              writePrefs = true;
            }
          }

          if (writePrefs) {
            savePrefs();
          }
        } catch (e) {
          aCallback(false);
          return;
        }

        aCallback(true);
      },
    };

    return [
      places,
      cookies,
      passwords,
      formData,
      dictionary,
      bookmarksBackups,
      session,
      tiefoxConsent,
      sync,
      times,
      telemetry,
      favicons,
    ].filter(r => r);
  }

  get startupOnlyMigrator() {
    // Startup refresh keeps the upstream pave-over semantics.
    // Outside startup this migrator must be listable in the
    // wizard, where getResources returns the live-import
    // resources instead; reporting startup-only there made
    // Firefox / old TieFox profiles unimportable.
    return MigrationUtils.isStartupMigration;
  }
}
