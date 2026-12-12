# VM test: the service starts, serves the editor UI on localhost only, and
# renders a PDF with the bundled Chromium as the service user.
{ pkgs, self }:
pkgs.testers.runNixOSTest {
  name = "storyprism";
  nodes.machine = {
    imports = [ self.nixosModules.default ];
    services.storyprism = {
      enable = true;
      photoprismUrl = "http://127.0.0.1:2342"; # nothing there: setup fails, the server runs on
    };
    virtualisation.memorySize = 2048;
  };
  testScript = ''
    machine.wait_for_unit("storyprism.service")
    machine.wait_until_succeeds("curl -sf http://127.0.0.1:3001/healthz")
    machine.succeed("curl -sf http://127.0.0.1:3001/ | grep -i '<title>storyprism'")
    machine.fail("ss -ltnH | grep ':3001' | grep -v 127.0.0.1")
    # the package's Chromium renders a PDF as the service user, sandbox on
    chromium = "${pkgs.lib.getExe pkgs.chromium}"
    machine.succeed(
      "systemd-run --wait --pipe -p User=storyprism -p Group=storyprism"
      " -p Environment=HOME=/var/lib/storyprism -p WorkingDirectory=/var/lib/storyprism"
      f" {chromium} --headless --disable-gpu --print-to-pdf=/var/lib/storyprism/test.pdf"
      " 'data:text/html,<h1>Ciao Storyprism</h1>'"
    )
    machine.succeed("head -c 5 /var/lib/storyprism/test.pdf | grep -q '%PDF-'")
  '';
}
