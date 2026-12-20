// SECRET 9 — tiny dependency-free Postgres client for the SQL tests.
// Talks to `psql` inside the test container over a pipe (docker exec -i).
// Each query is followed by \echo / \warn markers so stdout (rows) and
// stderr (errors) can be matched to the query that produced them.
import { spawn } from 'node:child_process';

export class Psql {
  /**
   * @param {string} container docker container name
   * @param {string|null} role  'anon' → SET ROLE anon (proves grants); null → postgres superuser
   */
  constructor(container, role) {
    this.p = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-h', '127.0.0.1',
      '-X', '-q', '-A', '-t', '-v', 'VERBOSITY=terse', '-v', 'ON_ERROR_STOP=0'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.out = ''; this.err = ''; this.n = 0; this.waiters = [];
    // setEncoding → StringDecoder: multi-byte (Korean) characters split across chunks stay intact
    this.p.stdout.setEncoding('utf8');
    this.p.stderr.setEncoding('utf8');
    this.p.stdout.on('data', (d) => { this.out += d; this.pump(); });
    this.p.stderr.on('data', (d) => { this.err += d; this.pump(); });
    this.chain = Promise.resolve();
    if (role) this.query(`set role ${role}`);
  }

  pump() {
    while (this.waiters.length) {
      const w = this.waiters[0];
      const mo = this.out.indexOf(w.mark + '\n'), me = this.err.indexOf(w.mark + '\n');
      if (mo < 0 || me < 0) return;
      const out = this.out.slice(0, mo); this.out = this.out.slice(mo + w.mark.length + 1);
      const err = this.err.slice(0, me); this.err = this.err.slice(me + w.mark.length + 1);
      this.waiters.shift();
      const em = err.match(/ERROR:\s+([^\n]*)/);
      w.resolve({ rows: out.split('\n').filter((x) => x !== ''), error: em ? em[1].trim() : null, stderr: err });
    }
  }

  /** run one SQL statement; resolves {rows: [text lines], error: string|null} */
  query(sql) {
    const mark = `__S9_${process.pid}_${++this.n}__`;
    return new Promise((resolve) => {
      this.waiters.push({ mark, resolve });
      this.p.stdin.write(`${sql.replace(/;\s*$/, '')};\n\\echo ${mark}\n\\warn ${mark}\n`);
    });
  }

  close() { try { this.p.stdin.end(); } catch (e) { /* ignore */ } }
}

/** dollar-quote a string for SQL */
export const dq = (s) => {
  let tag = 's9q'; while (s.includes(`$${tag}$`)) tag += 'x';
  return `$${tag}$${s}$${tag}$`;
};
