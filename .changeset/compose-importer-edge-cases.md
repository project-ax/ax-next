---
'@ax/skills-parser': patch
---

The compose importer reads four real-world shapes the way people meant them. A `./pgdata` bind on a database's data folder, or a `./.env` file bind, no longer marks the service as "your own app": the bind is dropped and reported, and the service imports. One unsafe writable path (say, `tmpfs: /dev/shm`) is now dropped and reported on its own instead of taking the whole service down with it. `profiles: e2e` written as a plain string counts as the `e2e` profile. And a service that is a YAML alias of another one (`b: *a`) is reported by name, so anything that depends on it says why it can't be imported instead of claiming `b` doesn't exist.
