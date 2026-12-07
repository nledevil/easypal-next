// EasyPal's hybrid file names and announcements. No browser APIs, so the tests run in Node;
// hybrid.js does the sending and fetching.

// Hybrid files are named "de_<call>-<n>-<name>" (EasyPal; "/" in the call is sent as "-").
// Returns the sender's callsign, or '' if the name isn't in that form.
export function hybridSender(remoteName) {
  const m = /^\.?de_(.+?)-\d+-./i.exec(remoteName || '');
  return m ? m[1].toUpperCase() : '';
}

// The server an announcement named, in the form our own server setting takes: the announcement's
// directory ends in HybridFiles1, which the relay adds back itself.
export function announcedServer(req) {
  return {
    host: String(req.host || ''), port: Number(req.port) || 21,
    user: String(req.user || ''), password: String(req.password || ''),
    directory: String(req.directory || '').replace(/^\/+|\/+$/g, '').replace(/\/?HybridFiles1$/i, ''),
  };
}
