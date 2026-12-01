import { t } from "@khidi/i18n";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { StrongReauthentication } from "./strong-reauthentication.tsx";

it.each([true, false])("offers the appropriate verification methods (shared device: %s)", sharedDevice => {
  const html = renderToStaticMarkup(createElement(StrongReauthentication, {
    sharedDevice, returnFocus: { current: null }, onCancel() {}, onSuccess() {}
  }));
  expect(html).toContain("<dialog");
  expect(html).toContain(t("passkey.reauth_title"));
  expect(html).toContain(t("auth.cancel"));
  expect(html).toContain('name="password"');
  expect(html).toContain('name="totpCode"');
  expect(html).toContain(t(sharedDevice ? "passkey.reauth_shared_help" : "passkey.reauth_help"));
  expect(html.includes(t("passkey.reauth_with_passkey"))).toBe(!sharedDevice);
});

it("offers first enrollment when the account has no verification method yet", () => {
  const html = renderToStaticMarkup(createElement(StrongReauthentication, {
    sharedDevice: false, returnFocus: { current: null }, onCancel() {}, onSuccess() {}, onChooseTotpSetup() {}
  }));
  expect(html).toContain(t("passkey.reauth_setup_help"));
  expect(html).toContain(t("passkey.totp_start"));
  expect(html).toContain(t("auth.cancel"));
  expect(html).not.toContain('name="totpCode"');
  expect(html).not.toContain(t("passkey.reauth_with_passkey"));
});
