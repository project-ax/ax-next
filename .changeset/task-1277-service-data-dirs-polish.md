---
'@ax/sandbox-protocol': patch
'@ax/skills-parser': patch
'@ax/channel-web': patch
---

A dev service that fails because it can't change who owns its writable folder (Postgres's initdb: "Operation not permitted") is now told to use a subfolder. It used to be told to add a folder it already had. The compose importer also knows the pgvector, PostGIS and TimescaleDB builds of Postgres, and the JVM `apache/kafka` image. It adds `-U postgres` to a bare `pg_isready` health check, which can't name a user on its own here. And when it can't add what an image needs, it says what and why, instead of quietly adding nothing. That covers a service at the 16-folder or 32-setting limit, and a volume inside the folder Postgres has to create for its data.
