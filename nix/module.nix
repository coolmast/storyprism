# NixOS module: StoryPrism as a systemd service.
#
#   services.storyprism = {
#     enable = true;
#     photoprismUrl = "http://127.0.0.1:2342";
#     # PHOTOPRISM_API_TOKEN=... (an app password), OPENAI_API_KEY=... and/or ANTHROPIC_API_KEY=... (optional)
#     environmentFile = "/run/secrets/storyprism.env";
#   };
#
# StoryPrism has no login of its own: it listens on 127.0.0.1 by default, put a
# reverse proxy with authentication in front of it before opening it up.
{ config, lib, pkgs, ... }:
let
  cfg = config.services.storyprism;
in
{
  options.services.storyprism = {
    enable = lib.mkEnableOption "StoryPrism, travel stories from PhotoPrism albums";

    package = lib.mkOption {
      type = lib.types.package;
      description = "The StoryPrism package (this flake's `packages.<system>.storyprism`).";
    };

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "Address to listen on. StoryPrism has no authentication of its own.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 3001;
      description = "Port for the editor UI and the API.";
    };

    photoprismUrl = lib.mkOption {
      type = lib.types.str;
      example = "http://127.0.0.1:2342";
      description = "PhotoPrism's base URL (`PHOTOPRISM_BASE_URL`), as the server reaches it.";
    };

    dataDir = lib.mkOption {
      type = lib.types.path;
      default = "/var/lib/storyprism";
      description = "Where the SQLite database and book exports live (`STORYPRISM_DATA_DIR`).";
    };

    environmentFile = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = ''
        File with secret settings, read at service start: `PHOTOPRISM_API_TOKEN` or
        `PHOTOPRISM_USERNAME` + `PHOTOPRISM_APP_PASSWORD`, `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY`.
      '';
    };

    environment = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = { SAAL_IMAGE_URL_BASE = "/home/me/Saal/images"; };
      description = "Further environment variables (see the README).";
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.storyprism = {
      isSystemUser = true;
      group = "storyprism";
      home = cfg.dataDir;
    };
    users.groups.storyprism = { };

    systemd.tmpfiles.settings.storyprism.${cfg.dataDir}.d = {
      user = "storyprism";
      group = "storyprism";
      mode = "0750";
    };

    systemd.services.storyprism = {
      description = "StoryPrism";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      environment = {
        HOST = cfg.host;
        PORT = toString cfg.port;
        PHOTOPRISM_BASE_URL = cfg.photoprismUrl;
        STORYPRISM_DATA_DIR = cfg.dataDir;
        HOME = cfg.dataDir; # Chromium's profile and caches
      } // cfg.environment;
      unitConfig.RequiresMountsFor = [ cfg.dataDir ];
      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        User = "storyprism";
        Group = "storyprism";
        Restart = "on-failure";
        # Hardening that leaves Chromium's sandbox (user namespaces) and V8's JIT working
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ReadWritePaths = [ cfg.dataDir ];
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" "AF_NETLINK" ];
        CapabilityBoundingSet = "";
        UMask = "0027";
      };
    };
  };
}
