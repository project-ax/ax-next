---
'@ax/skills-parser': patch
'@ax/channel-web': patch
---

Pasting a compose file with Postgres, Redis, MongoDB or Kafka (native) now brings in the folders those images write to, and the connector editor tells you what it added, so a stock database doesn't crash-loop on a read-only root. Postgres also gets `PGDATA` set to a subfolder, because it has to own its data folder and a fresh writable folder belongs to root. A service saved before this change keeps its old settings: paste the file again to pick this up.
