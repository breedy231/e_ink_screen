# Kindle Dashboard - Raspberry Pi Production Guide

**Status**: ✅ Production - Fully Operational
**Deployment Date**: November 1, 2025

## System Overview

- **Pi Server**: <PI_LAN_IP>:3000
- **Kindle Device**: <KINDLE_IP>
- **Update Frequency**: Every 15 minutes, 7am-10pm Central (dashboard-loop.sh)
- **Service**: `kindle-dashboard.service` (systemd)

---

## Quick Commands

### Pi Server Management

```bash
# SSH to Pi
ssh pi@<PI_LAN_IP>

# Check service status
sudo systemctl status kindle-dashboard

# Restart service
sudo systemctl restart kindle-dashboard

# View live logs
sudo journalctl -u kindle-dashboard -f

# View recent logs (last 50 lines)
sudo journalctl -u kindle-dashboard -n 50

# Test health endpoint
curl http://localhost:3000/health

# Check server resources
htop  # Press F4, type "node" to filter
```

### Kindle Dashboard Control

```bash
# SSH to Kindle
ssh root@<KINDLE_IP>

# Enter dashboard mode (stops framework, enables sleep prevention)
/mnt/us/dashboard/start.sh

# Exit dashboard mode (restarts framework, disables sleep prevention)
/mnt/us/dashboard/stop.sh

# Manual dashboard update
/mnt/us/dashboard/fetch-dashboard.sh --verbose

# Check loop logs (the persistent updater)
tail -f /mnt/us/dashboard/logs/dashboard-loop.log

# Check fetch logs
tail -f /mnt/us/dashboard/logs/fetch.log

# Check the loop is running
cat /mnt/us/dashboard/dashboard-loop.pid && ps | grep dashboard-loop | grep -v grep

# Check sleep prevention status (should be 1 when dashboard is active)
/usr/bin/lipc-get-prop com.lab126.powerd preventScreenSaver
```

### Which code is running?

The Pi has no git checkout, so a deploy can arrive without the server
restarting (or the other way round). `/health` shows what the running process
loaded:

```bash
curl http://localhost:3000/health   # on the Pi: look at "code"
```

- `code.id`: fingerprint of the server files when the process started
  (`null` if they could not be read; `/health` still answers 200).
- `code.startedAt`: when the process started.
- `code.files`: how many files went into the id.

Compare `code.id` with the one from a **clean, up-to-date checkout of `main`**
on the Mac: `node server/code-id.js` (prints `unknown` and exits 1 if the files
cannot be read). Same id: the Pi runs that code. Different id: either the deploy did not
arrive (`./deploy-to-pi.sh`), or it arrived but the service was not restarted
(`code.startedAt` is older than the deploy), or the Mac checkout is not clean
or not up to date. The id is computed once at startup, so it never changes
until the service restarts. The server also logs `Code id: <id>` at startup
(`sudo journalctl -u kindle-dashboard | grep "Code id"`).

To make that comparison with one command, run this **from the Mac** (a clean,
up-to-date `main` checkout, a machine that can reach the Pi):

```bash
cd server && node check-deploy.js http://<PI_LAN_IP>:3000
echo $?
```

It reads `<address>/health` and compares `code.id` with this checkout's id.
There is no default address; you always give one (the LAN address or
`<PI_TAILSCALE_IP>`, whichever the Mac can reach).

- Exit 0: `Pi runs this code (<id>)`.
- Exit 1: the ids differ (both are printed). Deploy and restart, or update this checkout.
- Exit 2: it could not tell: no address, the Pi is unreachable, the reply has
  no `code.id` (the Pi runs code from before `code` was added to `/health`, or
  is not this server), or this checkout's own id cannot be computed.

---

## Troubleshooting

### Issue: Dashboard not updating on Kindle

**Diagnosis:**
```bash
# On Kindle - Check the loop is alive
ps | grep dashboard-loop | grep -v grep
cat /mnt/us/dashboard/dashboard-loop.pid

# Check recent loop logs for errors
tail -50 /mnt/us/dashboard/logs/dashboard-loop.log

# Outside active hours (7am-10pm CT by default)? The loop skips fetches
# on purpose - check ACTIVE_HOURS_* in config/dashboard.conf.
```

**Solution:**
```bash
# Restart dashboard mode (kills stale loop, stops framework, relaunches)
sh /mnt/us/dashboard/stop.sh
sh /mnt/us/dashboard/start.sh

# Or reboot - the upstart job /etc/upstart/dashboard.conf relaunches on boot
```

### Issue: Kindle goes to sleep

**Diagnosis:**
```bash
# Check sleep prevention status
/usr/bin/lipc-get-prop com.lab126.powerd preventScreenSaver
# Should return: 1

# Check if framework is stopped
ps aux | grep framework | grep -v grep
# Should return: nothing (framework stopped)
```

**Solution:**
```bash
# Re-enable sleep prevention
/usr/bin/lipc-set-prop com.lab126.powerd preventScreenSaver 1

# Stop framework
/sbin/stop framework

# Verify
/usr/bin/lipc-get-prop com.lab126.powerd preventScreenSaver
```

### Issue: Pi server not responding

**Diagnosis:**
```bash
# From Mac - Test connectivity
ping -c 3 <PI_LAN_IP>
curl http://<PI_LAN_IP>:3000/health

# On Pi - Check service status
ssh pi@<PI_LAN_IP>
sudo systemctl status kindle-dashboard
```

**Solution:**
```bash
# Restart service
sudo systemctl restart kindle-dashboard

# Check logs for errors
sudo journalctl -u kindle-dashboard -n 100

# If service won't start, check dependencies
cd ~/e_ink_screen/server
npm list canvas
~/e_ink_screen/venv/bin/python3 -c "from PIL import Image; print('Pillow OK')"
```

### Issue: Weather data is stale

**Solution:**
```bash
# On Pi - Clear weather cache
ssh pi@<PI_LAN_IP>
rm -f ~/e_ink_screen/server/cache/weather_cache.json

# Force fresh weather fetch
curl "http://localhost:3000/dashboard?refresh=true" -o /tmp/test.png
```

---

## Maintenance Tasks

### Update Dashboard Code

```bash
# From Mac - Deploy updated code to Pi
cd /path/to/e_ink_screen

./deploy-to-pi.sh   # npm ci if package-lock.json changed, rsync, systemd restart
```

Production deploys are manual rsync via `deploy-to-pi.sh`, not a git checkout on
the Pi. `pi/setup-auto-deploy.sh` exists to set up a `kindle-dashboard-updater.timer`
that git-pulls and restarts automatically, but it has never been run on this Pi —
treat any mention of that timer elsewhere as aspirational, not live, until it is.

### Update Kindle Scripts

```bash
# From Mac - Deploy updated scripts
cd /path/to/e_ink_screen

export KINDLE_PASSWORD='...'
./deploy-kindle.sh --restart   # ships the full live script set
```

### Feed alerts

When a data feed (Todoist, FitLocal, calendar, RSS, CTA bus/train/alerts,
weather, horoscope) has been failing for 2 hours, the server sends one Discord message,
"`<feed>` feed failing". It also needs at least 3 failed tries, because feeds
are only asked when a screen needs them (weather needs 2: it is asked once a
night). There is no timer: the check runs when a feed is asked. One message per
outage; a failed send is tried up to 3 times; nothing is sent when the feed
works again. Without `DISCORD_WEBHOOK_URL` nothing is sent. The time is
`FEED_ALERT_AFTER_MS` in `~/dashboard-server/.env` (default 7200000 = 2 hours).

Look at `http://<PI_LAN_IP>:3000/health` first: `feeds.<name>` shows the state,
`failingSince`, `lastOkAt` and the last error. An expired Todoist or calendar
token is the usual cause and needs a new value in `~/dashboard-server/.env`,
then a restart of the `kindle-dashboard` service.

The server also tells you when it cannot draw at all: if every fresh render
of `/dashboard` has failed for 30 minutes (and at least 3 times, since one
Kindle fetch tries 3 times within seconds), one Discord message,
"Dashboard cannot draw", says so and shows the last error. A good render
re-arms it; there is no "works again" message. A fetch answered from the
60-second image cache, or one with a `?layout=` typed in, does not count either
way. Only the desk Kindle's renders count (no `?device=`, or `v0` in any case): a
`?device=kitchen` render, good or bad, does not. Without `DISCORD_WEBHOOK_URL`
nothing is sent. `/health` `render` shows the same facts. The time and the number
of tries are fixed in code, not settings.

### Monitor System Health (24-hour check)

```bash
# On Pi - Check service uptime and stability
sudo systemctl status kindle-dashboard

# Check for service restarts (should be 0)
sudo journalctl -u kindle-dashboard --since "24 hours ago" | grep -i restart

# Check error count
sudo journalctl -u kindle-dashboard --since "24 hours ago" | grep -i error | wc -l

# On Kindle - Check successful updates
ssh root@<KINDLE_IP>
grep "Update successful" /mnt/us/dashboard/logs/dashboard-loop.log | tail -20

# Check error count
grep -i error /mnt/us/dashboard/logs/dashboard-loop.log | tail -20
```

---

## System Architecture

```
┌─────────────────────────┐
│   Raspberry Pi Server   │
│   <PI_LAN_IP>:3000   │
│                         │
│  ┌──────────────────┐   │
│  │  Node.js Server  │   │
│  │  (systemd)       │   │
│  └────────┬─────────┘   │
│           │             │
│  ┌────────▼─────────┐   │
│  │ Dashboard Engine │   │
│  │ (Canvas + PIL)   │   │
│  └────────┬─────────┘   │
│           │             │
│  ┌────────▼─────────┐   │
│  │ Weather Service  │   │
│  │ (30min cache)    │   │
│  └──────────────────┘   │
└─────────┬───────────────┘
          │ HTTP (26KB PNG)
          │ Every 15 minutes
          │
┌─────────▼───────────────┐
│   Kindle Touch Device   │
│   <KINDLE_IP>        │
│                         │
│  ┌──────────────────┐   │
│  │   Cron (*/5)     │   │
│  └────────┬─────────┘   │
│           │             │
│  ┌────────▼─────────┐   │
│  │ fetch-dashboard  │   │
│  │ (wget → eips)    │   │
│  └────────┬─────────┘   │
│           │             │
│  ┌────────▼─────────┐   │
│  │  E-ink Display   │   │
│  │  (800x600)       │   │
│  └──────────────────┘   │
└─────────────────────────┘
```

---

## Configuration Files

### Pi Server Config
- **Env file**: `~/dashboard-server/.env` (loaded by systemd EnvironmentFile — verified 2026-08-07)
- **Systemd**: `/etc/systemd/system/kindle-dashboard.service`
- **Server Code**: `~/dashboard-server/server/` (plain rsynced files, not a git checkout)
- **Python Venv**: `~/dashboard-server/venv/`
- **TRMNL keys** (optional, off by default): `TRMNL_MODE`, `TRMNL_BASE_URL`,
  `TRMNL_DEVICE_MAC`, `TRMNL_API_KEY`, `TRMNL_CACHE_TTL_MS`, `TRMNL_ROTATION`,
  `TRMNL_SLOT_MINUTES` — see `TRMNL_SETUP.md` for the full setup runbook.

### Kindle Config
- **Main Config**: `/mnt/us/dashboard/config/dashboard.conf`
- **Boot job**: `/etc/upstart/dashboard.conf` (execs on-boot.sh)
- **Scripts**: `/mnt/us/dashboard/*.sh`
- **Logs**: `/mnt/us/dashboard/logs/`

---

## Performance Metrics

### Expected Values
- **Pi CPU Usage**: <5% idle, <30% during generation
- **Pi Memory**: ~80-150MB
- **Dashboard Generation**: <2 seconds
- **Image Size**: ~26KB (optimized PNG)
- **Network Latency**: <100ms (local network)
- **Kindle Update Time**: ~5 seconds total

### Monitoring Commands
```bash
# On Pi - Check generation time
sudo journalctl -u kindle-dashboard -n 100 | grep "Served dashboard"

# On Pi - Check resource usage
top -b -n 1 | grep node

# From Mac - Test response time
time curl -o /dev/null http://<PI_LAN_IP>:3000/dashboard
```

---

## Backup and Recovery

### Backup Important Files

```bash
# From Mac - Backup Pi configuration
ssh pi@<PI_LAN_IP> "tar czf ~/dashboard-backup-$(date +%Y%m%d).tar.gz ~/dashboard-server/.env ~/dashboard-server/cache"
scp pi@<PI_LAN_IP>:~/dashboard-backup-*.tar.gz ~/backups/

# Backup Kindle configuration
ssh root@<KINDLE_IP> "tar czf /tmp/kindle-dashboard-backup.tar.gz /mnt/us/dashboard"
scp root@<KINDLE_IP>:/tmp/kindle-dashboard-backup.tar.gz ~/backups/
```

### Restore from Backup

```bash
# Restore Pi server
scp ~/backups/dashboard-backup-*.tar.gz pi@<PI_LAN_IP>:~/
ssh pi@<PI_LAN_IP>
tar xzf dashboard-backup-*.tar.gz
sudo systemctl restart kindle-dashboard

# Restore Kindle files
scp ~/backups/kindle-dashboard-backup.tar.gz root@<KINDLE_IP>:/tmp/
ssh root@<KINDLE_IP>
cd /
tar xzf /tmp/kindle-dashboard-backup.tar.gz
```

---

## Next Steps / Future Enhancements

- [ ] Add battery level monitoring to dashboard display
- [ ] Implement calendar integration (Google Calendar)
- [ ] Add RSS news feed widget
- [ ] Create weather alerts/notifications
- [ ] Implement dashboard themes/layouts selector
- [ ] Add task list integration (Todoist, etc.)

---

**Last Updated**: November 1, 2025
**Maintained By**: Project Owner
**Support**: See CLAUDE.md for detailed technical documentation
