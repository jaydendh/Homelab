"""The SOC: compares how things are with how they were, raises alerts, and tells me on Discord.

No AI decides whether an alert exists or is sent. The agents only add what they think of it."""

import json
import re
import urllib.error
import urllib.request

# ---------- what is suspicious ----------

GUESSES = 60          # wrong sign-ins from one address in one report before it is worth an alert
SILENT = 2 * 3600     # seconds without a report before a machine counts as silent


def alarm(key, severity, target, title, text, evidence=()):
    return {"key": key, "severity": severity, "target": target, "title": title, "text": text, "evidence": list(evidence)}


def in_cluster(before, now):
    """What changed in the cluster. `before` is None the first time: then there is nothing to compare."""
    if before is None:
        return []
    out = []
    new = lambda topic: sorted(set(now[topic].splitlines()) - set(before.get(topic, "").splitlines()) - {""})
    for x in new("cluster/strong-accounts"):
        who = x.split(" through ")[0]
        out.append(alarm(f"rights {x}", "high", who, f"{who} got strong rights over the cluster", "If you did not merge this, somebody may be making a way in for later.", [x]))
    old = {x.split(" ")[0]: x for x in before.get("cluster/pods", "").splitlines()}
    known = {i.split("@")[0].rsplit(":", 1)[0] for x in old.values() for i in re.search(r" images=(\S*)", x)[1].split(",")}
    for x in new("cluster/pods"):
        name = x.split(" ")[0]
        power = x.split(" powers=")[1]
        if power != "none" and (name not in old or old[name].split(" powers=")[1] != power):
            out.append(alarm(f"powers {name} {power}", "high", name, f"{name} started with power over its machine", "New apps rarely need this. Check that it came from your repository.", [power]))
        strange = [i for i in re.search(r" images=(\S*)", x)[1].split(",") if i.split("@")[0].rsplit(":", 1)[0] not in known]
        if strange:
            out.append(alarm(f"image {name} {strange}", "medium", name, f"{name} runs an image that was never seen here", "Fine if you just added this app.", strange))
    for x in new("cluster/services"):
        name = x.split(" ")[0]
        if "type=NodePort" in x or "type=LoadBalancer" in x:
            out.append(alarm(f"service {x}", "medium", name, f"{name} was opened on the machines themselves", "It can now be reached without Traefik.", [x]))
    gone = sorted(set(before.get("cluster/network-rules", "").splitlines()) - set(now["cluster/network-rules"].splitlines()) - {""})
    for x in gone:
        out.append(alarm(f"rule gone {x}", "medium", x.split(" ")[0], f"The network rule {x.split(' ')[0]} is gone", "Apps it kept apart may reach each other now.", [x]))
    return out


def on_machine(name, before, now, known, public=False):
    """What changed on a machine, from two of its reports. `known` are the sign-ins seen before."""
    out = []
    for address, tries in now["failed"].items():
        inside = [x for x in now["logins"] if f"from {address} " in x + " "]
        if inside and tries >= 10:
            out.append(alarm(f"guessed {name} {address}", "critical", name, f"Somebody may have guessed a password on {name}", f"{tries} wrong tries, and then a sign-in, from the same address.", [*inside, f"{tries} failed tries from {address}"]))
        elif tries >= GUESSES:
            out.append(alarm(f"guessing {name} {address}", "medium", name, f"Somebody is trying passwords on {name}", f"{tries} wrong tries from one address. None worked.", [f"{tries} failed tries from {address}"]))
    if before is None:
        return out
    for x in sorted(set(now["logins"]) - set(known)):
        out.append(alarm(f"login {name} {x}", "high", name, f"New sign-in on {name}", "This user never signed in from this address before. If it was you, close this.", [x]))
    for kind, word in (("users", "account"), ("admins", "administrator")):
        for x in sorted(set(now[kind]) - set(before[kind])):
            out.append(alarm(f"{word} {name} {x}", "high", name, f"New {word} on {name}: {x}", "Attackers make accounts to get back in. Check that you made it.", [f"{word} {x}"]))
    for x in sorted(set(now["ports"]) - set(before["ports"])):
        out.append(alarm(f"port {name} {x}", "high" if public else "medium", name, f"{name} listens on a new port", "Fine if you just installed something.", [x]))
    if before["sshd"].get("passwordauthentication") == "no" and now["sshd"].get("passwordauthentication") == "yes":
        out.append(alarm(f"sshd {name}", "high", name, f"SSH on {name} accepts passwords again", "It only accepted keys before.", ["passwordauthentication yes"]))
    if [x.lower() for x in before["firewall"][:1]] == ["active"] and [x.lower() for x in now["firewall"][:1]] != ["active"]:
        out.append(alarm(f"firewall {name}", "high", name, f"The firewall on {name} was turned off", "Every open port can be reached now.", now["firewall"][:3]))
    return out


def on_network(before, found):
    out = []
    for name, ports in found.items():
        for p in sorted(set(ports) - set((before or {}).get(name, ports))):
            out.append(alarm(f"door {name} {p}", "medium", name, f"{name} answers on a new port: {p}", "Fine if you just installed something.", [f"tcp {p} open"]))
    return out


# ---------- Discord ----------

HOOK = re.compile(r"https://(?:discord|discordapp)\.com/api/webhooks/\d{5,25}/[\w-]{20,120}")
COLOURS = {"critical": 0xFF5F57, "high": 0xFF9F5A, "medium": 0xF1E26A, "low": 0x8A8F98, "": 0x86E29B}
IPV4 = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
IPV6 = re.compile(r"(?<![\w:])(?=[\da-fA-F:]*::|(?:[\da-fA-F]+:){4})[\da-fA-F:]{3,}")  # hardware addresses too


def clean(text, limit):
    """Addresses stay at home, nobody is pinged, and a log line can't draw a link or a heading."""
    text = IPV6.sub("[address]", IPV4.sub("[address]", str(text)))
    text = re.sub(r"([\\`*_~|>\[\]()#])", r"\\\1", text).replace("@", "@\u200b").replace("://", ":\u200b//")
    return text if len(text) <= limit else text[:limit - 1].rstrip("\\") + "…"


class Discord:
    """One webhook per channel. A webhook can only post, so nothing on Discord can reach into the lab."""

    CHANNELS = ("alerts", "findings", "daily", "agents")
    PER_HOUR = 20

    def __init__(self, folder, store, page="", send=None):
        self.folder, self.store, self.page, self.post = folder, store, page, send or self._post

    WHAT = {"alerts": "High and critical alerts show up here.", "findings": "New critical weak spots show up here.",
            "daily": "The daily report shows up here at 8:00.", "agents": "My agents write here when they wait for me."}

    def test(self):
        """One message to each channel that has a webhook of its own, so that a mixed-up one is easy to see."""
        own = [c for c in self.CHANNELS if self.hook(c) and (c == "alerts" or self.hook(c) != self.hook("alerts"))]
        return any([self.tell(c, "Herald", f"Test for #{c}", self.WHAT[c]) for c in own])

    def hook(self, channel):
        """A missing channel falls back to `alerts`, so one webhook is enough to start with."""
        for name in (channel, "alerts"):
            try:
                url = (self.folder / name).read_text().strip()
            except OSError:
                continue
            if HOOK.fullmatch(url):
                return url
        return None

    def ready(self):
        return {c: bool(self.hook(c)) for c in self.CHANNELS}

    def tell(self, channel, who, title, text, severity="", fields=()):
        """Puts a message in the queue. It is sent by `deliver`, and again later when Discord does not answer."""
        if not self.hook(channel):
            return False
        embed = {"title": clean(title, 240), "description": clean(text, 1500), "color": COLOURS[severity]}
        if fields:
            embed["fields"] = [{"name": clean(n, 200), "value": clean(v, 900) or "-", "inline": False} for n, v in fields][:10]
        if self.page:
            embed["footer"] = {"text": f"Details: {self.page}"}
        body = {"username": who[:80], "embeds": [embed], "allowed_mentions": {"parse": []}}
        self.store.run("INSERT INTO mail VALUES (NULL,?,?,?,?,0,0)", self.store.clock(), channel, who, json.dumps(body))
        return True

    def _post(self, url, body):
        request = urllib.request.Request(url, body.encode(), {"Content-Type": "application/json", "User-Agent": "DiscordBot (homelab, 1)"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, 0
        except urllib.error.HTTPError as err:
            with err:
                wait = err.headers.get("Retry-After", "")
                return err.code, float(wait) if re.fullmatch(r"[\d.]{1,8}", wait) else 0

    def deliver(self):
        now = self.store.clock()
        sent = [t for t in self.store.get("sent", []) if now - t < 3600]
        for mail in self.store.rows("SELECT * FROM mail WHERE after <= ? ORDER BY id LIMIT 5", now):
            url = self.hook(mail["channel"])
            if len(sent) >= self.PER_HOUR:
                break  # the rest waits for the next hour, so a flood can't bury what matters
            try:
                status, wait = self.post(url, mail["body"]) if url else (404, 0)
            except (OSError, ValueError):
                status, wait = 0, 0
            if 200 <= status < 300:
                sent.append(now)
                self.store.run("DELETE FROM mail WHERE id = ?", mail["id"])
            elif mail["tries"] >= 8 or status in (400, 401, 403, 404):  # it will never work: the hub still shows the alert
                self.store.run("DELETE FROM mail WHERE id = ?", mail["id"])
                self.store.set("discord-problem", {"at": now, "status": status})
            else:
                self.store.run("UPDATE mail SET tries = tries + 1, after = ? WHERE id = ?", now + max(wait, 30 * 2 ** mail["tries"]), mail["id"])
        self.store.set("sent", sent)
