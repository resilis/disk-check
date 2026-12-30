# disk-check

Checks the disk of an app on Resilis. It writes files with checksums, reads them back, and times small synchronous writes.

Set `CHECK_TOKEN` and send it as `X-Check-Token`. `DISK_PATH` is `/var/data` unless set.

- `GET /space`: size and free space
- `POST /write?name=a&mib=64`: a random file and its checksum
- `GET /verify`: reads every file and compares checksums
- `POST /small?seconds=10`: how long 4 KiB synced writes take
