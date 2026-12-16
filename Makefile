# base-browser: one long-lived headless Chrome per VM, a dashboard to watch it,
# agent-browser wired to it. See README.md.
-include .env

CDP_PORT       ?= 9222
DASHBOARD_PORT ?= 9223
TABS_PORT      ?= 9224
# Address the dashboard listens on. Default: the VM's primary IPv4.
BIND_HOST      ?= $(shell ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($$i=="src"){print $$(i+1); exit}}')
# Name printed by `make url` (e.g. a DNS name for this VM).
PUBLIC_HOST    ?= $(BIND_HOST)
SESSION        ?= base-browser
CHROME         ?= $(shell for b in google-chrome-stable google-chrome chromium chromium-browser; do command -v $$b && exit; done; ls -d $$HOME/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | tail -1)
NODE_DIR       ?= $(patsubst %/,%,$(dir $(shell command -v node)))

STATE_DIR   := $(HOME)/.local/state/base-browser
PROFILE_DIR := $(STATE_DIR)/profile
UNIT_DIR    := $(HOME)/.config/systemd/user
UNITS       := base-browser-chrome.service base-browser-attach.service base-browser-show.service base-browser-tabs.service
BIN         := $(CURDIR)/node_modules/.bin
AB_CONFIG   := $(HOME)/.agent-browser/config.json

.PHONY: help install check deps units agent-config linger chrome up down restart status url tabs logs tidy uninstall

help:
	@echo "make install    check, install pinned CLIs, install + start the systemd user units"
	@echo "make status     units, CDP and dashboard health (non-zero exit if anything is down)"
	@echo "make url        dashboard URL (token included) and tabs page URL"
	@echo "make tabs       each tab's owning agent-browser session; orphans; tabs moved outside their session"
	@echo "make tidy       list orphan/parked tabs and stale sessions (tab gone, idle >= STALE_HOURS=2); CLOSE=1 cleans up"
	@echo "make up|down|restart|logs|uninstall"
	@echo "make chrome     download Playwright's Chromium when the VM has no Chrome (uses sudo for deps)"

install: check deps units agent-config linger
	systemctl --user daemon-reload
	systemctl --user enable --now $(UNITS)
	@$(MAKE) --no-print-directory status

check:
	@command -v node >/dev/null || { echo "node not found" >&2; exit 1; }
	@command -v pnpm >/dev/null || { echo "pnpm not found" >&2; exit 1; }
	@command -v curl >/dev/null || { echo "curl not found" >&2; exit 1; }
	@[ -n "$(CHROME)" ] || { echo "no Chrome/Chromium found: install one, run 'make chrome', or set CHROME=" >&2; exit 1; }
	@[ -n "$(BIND_HOST)" ] || { echo "could not detect BIND_HOST; set it in .env" >&2; exit 1; }
	@echo "chrome=$(CHROME) bind=$(BIND_HOST):$(DASHBOARD_PORT) cdp=127.0.0.1:$(CDP_PORT)"

deps:
	pnpm install --frozen-lockfile

units:
	mkdir -p $(UNIT_DIR) $(PROFILE_DIR)
	for u in $(UNITS); do \
	  sed -e 's#@CHROME@#$(CHROME)#g' -e 's#@CDP_PORT@#$(CDP_PORT)#g' \
	      -e 's#@DASHBOARD_PORT@#$(DASHBOARD_PORT)#g' -e 's#@BIND_HOST@#$(BIND_HOST)#g' \
	      -e 's#@PROFILE_DIR@#$(PROFILE_DIR)#g' -e 's#@STATE_DIR@#$(STATE_DIR)#g' \
	      -e 's#@SESSION@#$(SESSION)#g' -e 's#@NODE_DIR@#$(NODE_DIR)#g' -e 's#@BIN@#$(BIN)#g' \
	      -e 's#@TABS_PORT@#$(TABS_PORT)#g' -e 's#@REPO@#$(CURDIR)#g' \
	      systemd/$$u > $(UNIT_DIR)/$$u; \
	done

# Every agent-browser call on this VM defaults to the shared Chrome, one pinned tab per session.
# `base-browser <target>` runs this Makefile from anywhere.
agent-config:
	mkdir -p $(HOME)/.local/bin
	ln -sf $(BIN)/agent-browser $(HOME)/.local/bin/agent-browser
	ln -sf $(CURDIR)/bin/base-browser $(HOME)/.local/bin/base-browser
	node -e 'const fs=require("fs"),[p,port]=process.argv.slice(1);let c={};try{c=JSON.parse(fs.readFileSync(p,"utf8"))}catch{};Object.assign(c,{cdp:port,pinTab:true});fs.mkdirSync(require("path").dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(c,null,2)+"\n")' $(AB_CONFIG) $(CDP_PORT)

# Keep user units running with nobody logged in, and start them at boot.
linger:
	@loginctl show-user $(USER) -p Linger | grep -q yes || loginctl enable-linger $(USER) \
	  || echo "warning: enable-linger failed; units stop at logout. Run: sudo loginctl enable-linger $(USER)" >&2

chrome:
	$(BIN)/playwright install --with-deps chromium

up:
	systemctl --user start $(UNITS)

down:
	systemctl --user stop $(UNITS)

restart:
	systemctl --user restart $(UNITS)

status:
	@ok=0; \
	for u in $(UNITS); do s=$$(systemctl --user is-active $$u); printf '%-30s %s\n' $$u $$s; [ $$s = active ] || ok=1; done; \
	v=$$(curl -sf http://127.0.0.1:$(CDP_PORT)/json/version | sed -n 's/.*"Browser": "\(.*\)".*/\1/p'); \
	printf '%-30s %s\n' "cdp 127.0.0.1:$(CDP_PORT)" "$${v:-DOWN}"; [ -n "$$v" ] || ok=1; \
	for i in 1 2 3 4 5 6 7 8 9 10; do c=$$(curl -s -o /dev/null -w '%{http_code}' http://$(BIND_HOST):$(DASHBOARD_PORT)/); [ $$c = 302 ] && break; sleep 0.5; done; \
	printf '%-30s %s\n' "dashboard $(BIND_HOST):$(DASHBOARD_PORT)" "$$( [ $$c = 302 ] && echo up || echo DOWN)"; [ $$c = 302 ] || ok=1; \
	for i in 1 2 3 4 5 6 7 8 9 10; do t=$$(curl -s -o /dev/null -w '%{http_code}' http://$(BIND_HOST):$(TABS_PORT)/); [ $$t = 200 ] && break; sleep 0.5; done; \
	printf '%-30s %s\n' "tabs page $(BIND_HOST):$(TABS_PORT)" "$$( [ $$t = 200 ] && echo up || echo DOWN)"; [ $$t = 200 ] || ok=1; \
	exit $$ok

# The dashboard hands its token to any client by redirect; print the resolved URL.
url:
	@loc=$$(curl -s -o /dev/null -w '%{redirect_url}' http://$(BIND_HOST):$(DASHBOARD_PORT)/); \
	[ -n "$$loc" ] || { echo "dashboard not answering on $(BIND_HOST):$(DASHBOARD_PORT); try 'make status'" >&2; exit 1; }; \
	echo "$$loc" | sed 's#//$(BIND_HOST):#//$(PUBLIC_HOST):#'; \
	echo "http://$(PUBLIC_HOST):$(TABS_PORT)/  (tabs page)"; \
	case "$(BIND_HOST)" in 127.*|localhost) echo "loopback only; tunnel first: ssh -NT -L $(DASHBOARD_PORT):localhost:$(DASHBOARD_PORT) -L $(TABS_PORT):localhost:$(TABS_PORT) <this-vm>" >&2;; esac

logs:
	journalctl --user $(addprefix -u ,$(UNITS)) -n 100 --no-pager

tabs:
	@node bin/tabs.mjs $(CDP_PORT)

tidy:
	@AGENT_BROWSER=$(BIN)/agent-browser node bin/tidy.mjs $(CDP_PORT) $(if $(CLOSE),--close)

# Keeps the browser profile (logins) in $(PROFILE_DIR).
uninstall:
	-systemctl --user disable --now $(UNITS)
	rm -f $(addprefix $(UNIT_DIR)/,$(UNITS))
	systemctl --user daemon-reload
	@[ "$$(readlink $(HOME)/.local/bin/agent-browser)" != "$(BIN)/agent-browser" ] || rm -f $(HOME)/.local/bin/agent-browser
	@[ "$$(readlink $(HOME)/.local/bin/base-browser)" != "$(CURDIR)/bin/base-browser" ] || rm -f $(HOME)/.local/bin/base-browser
	@[ ! -f $(AB_CONFIG) ] || node -e 'const fs=require("fs"),p=process.argv[1];const c=JSON.parse(fs.readFileSync(p,"utf8"));delete c.cdp;delete c.pinTab;fs.writeFileSync(p,JSON.stringify(c,null,2)+"\n")' $(AB_CONFIG)
