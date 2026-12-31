CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  photo BLOB,
  photo_w INTEGER,
  photo_h INTEGER,
  sent_at INTEGER NOT NULL,
  delivered_at INTEGER,
  read_at INTEGER
);
CREATE INDEX messages_sent ON messages (sent_at);
CREATE INDEX messages_unread ON messages (sent_at) WHERE read_at IS NULL;

CREATE TABLE login_attempts (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX login_attempts_ip ON login_attempts (ip, at);

CREATE TABLE house (id INTEGER PRIMARY KEY CHECK (id = 1), last_seen INTEGER);
INSERT INTO house (id, last_seen) VALUES (1, NULL);
