'use strict';
// Interactive password rotation for the `alex` user.
//   1. Prompts for a new password (input is hidden — characters not echoed).
//   2. Hashes it with bcrypt (cost 12).
//   3. Replaces APP_PASSWORD_HASH inside ../.env (creates the line if absent).
// SECURITY:
//   - The plaintext password is never logged, printed, or written to disk.
//   - Only the resulting bcrypt hash (a one-way value) lands in .env.
//   - .env is git-ignored, so the hash never leaves your machine via git.

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcryptjs');

const ENV_PATH = path.join(__dirname, '..', '.env');

// Read a line from stdin without echoing characters (so a shoulder-surfer
// can't read the password from your terminal).
function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const stdin = process.stdin;
    process.stdout.write(question);
    // Hide echo while typing
    const onData = () => process.stdout.write('');
    stdin.on('data', onData);
    const origWrite = rl._writeToOutput;
    rl._writeToOutput = function (s) {
      if (s === '\r\n' || s === '\n') origWrite.call(rl, s);
      // otherwise: swallow — no echo
    };
    rl.question('', (answer) => {
      stdin.removeListener('data', onData);
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

(async () => {
  console.log('--- שינוי סיסמה למשתמש alex ---');
  console.log('(התווים שתקיש לא יוצגו על המסך — זה תקין)');
  const pw1 = await promptHidden('סיסמה חדשה: ');
  if (pw1.length < 8) {
    console.error('שגיאה: הסיסמה קצרה מדי (לפחות 8 תווים).');
    process.exit(1);
  }
  const pw2 = await promptHidden('אישור (הקלד שוב): ');
  if (pw1 !== pw2) {
    console.error('שגיאה: הסיסמאות לא תואמות. נסה שוב.');
    process.exit(1);
  }
  const hash = bcrypt.hashSync(pw1, 12);

  // Update .env in place — replace APP_PASSWORD_HASH=... (or append if absent).
  let env = '';
  try { env = fs.readFileSync(ENV_PATH, 'utf8'); }
  catch { console.error('שגיאה: לא נמצא קובץ .env בנתיב', ENV_PATH); process.exit(1); }

  const line = `APP_PASSWORD_HASH=${hash}`;
  const updated = /^APP_PASSWORD_HASH=.*$/m.test(env)
    ? env.replace(/^APP_PASSWORD_HASH=.*$/m, line)
    : (env.endsWith('\n') ? env + line + '\n' : env + '\n' + line + '\n');

  fs.writeFileSync(ENV_PATH, updated, 'utf8');
  console.log('\n✓ הסיסמה הוחלפה ב-.env בהצלחה.');
  console.log('  הפעל מחדש את השרת כדי שהשינוי ייכנס לתוקף.');
  console.log('\nלשימוש ב-Render (כשתעלה לאוויר), זה ה-HASH שצריך להדביק שם:');
  console.log(hash);
})();
