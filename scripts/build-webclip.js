/**
 * Fabrique un raccourci iPhone (profil de configuration « Web Clip ») :
 * une fois installé, une icône Mybudget sur l'écran d'accueil ouvre le site en plein écran.
 *
 *   node scripts/build-webclip.js [adresse]      (par défaut https://demo.crossbar.fr/)
 *
 * Sorties :
 *   dist/mybudget.mobileconfig    à envoyer par mail ou AirDrop
 *   public/mybudget.mobileconfig  téléchargeable sur <adresse>/mybudget.mobileconfig
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const url = new URL(process.argv[2] || "https://demo.crossbar.fr/");
if (url.protocol !== "https:") {
  console.error("L'adresse doit être en https://");
  process.exit(1);
}
const ROOT = path.join(__dirname, "..");
const icon = fs.readFileSync(path.join(ROOT, "public", "icons", "apple-touch-icon.png")).toString("base64");

// UUID stables (dérivés de l'adresse) : réinstaller le profil remplace l'ancien au lieu d'en ajouter un second
const uuid = (salt) => {
  const h = crypto.createHash("sha256").update(salt + url.href).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
};
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const id = "fr.mybudget." + url.hostname.split(".").reverse().join(".");

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.webClip.managed</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>${id}.webclip</string>
      <key>PayloadUUID</key><string>${uuid("webclip")}</string>
      <key>PayloadDisplayName</key><string>Raccourci Mybudget</string>
      <key>Label</key><string>Mybudget</string>
      <key>URL</key><string>${esc(url.href)}</string>
      <key>Icon</key><data>${icon.replace(/.{1,76}/g, "\n      $&")}
      </data>
      <key>IsRemovable</key><true/>
      <key>FullScreen</key><true/>
      <key>Precomposed</key><true/>
    </dict>
  </array>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>${id}</string>
  <key>PayloadUUID</key><string>${uuid("profile")}</string>
  <key>PayloadDisplayName</key><string>Mybudget</string>
  <key>PayloadDescription</key><string>Ajoute l'icône Mybudget sur l'écran d'accueil (${esc(url.host)}). Aucun autre réglage de l'iPhone n'est modifié.</string>
  <key>PayloadOrganization</key><string>Mybudget</string>
  <key>PayloadRemovalDisallowed</key><false/>
</dict>
</plist>
`;

for (const out of [path.join(ROOT, "dist", "mybudget.mobileconfig"), path.join(ROOT, "public", "mybudget.mobileconfig")]) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, plist);
  console.log(`${path.relative(ROOT, out)} (${Math.round(plist.length / 1024)} Ko) → ${url.href}`);
}
