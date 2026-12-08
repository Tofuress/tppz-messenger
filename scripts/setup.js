const fs = require('node:fs');
const { randomBytes } = require('node:crypto');

if (!fs.existsSync('.env')) {
  const example = fs.readFileSync('.env.example', 'utf8');
  const secret = randomBytes(32).toString('hex');
  fs.writeFileSync('.env', example.replace('JWT_SECRET=', 'JWT_SECRET=' + secret), { flag: 'wx', mode: 0o600 });
}
