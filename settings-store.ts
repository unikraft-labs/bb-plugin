import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  parseSettings,
  SETTING_DESCRIPTORS,
  type Connection,
  type PluginSettings,
} from "./configuration";
import { fromLegacy, LEGACY_DESCRIPTORS } from "./legacy-settings";

type BastionMode = PluginSettings["mode"];

const SETTINGS_KEY = "settings";
const TOKEN_FILES: Record<BastionMode, string> = {
  managed: "bastion-token",
  external: "own-bastion-token",
};

export type SettingsPatch = Partial<PluginSettings> & { bastionToken?: string };

export interface SettingsStore {
  // bb cannot remove a setting from its form while the plugin runs, so the
  // form shows the old settings until the plugin loads again.
  formIsOld: boolean;
  settings(): PluginSettings;
  connection(): Promise<Connection>;
  update(patch: SettingsPatch): Promise<void>;
  onConnectionChange(listener: () => void): void;
}

interface ConnectionForm {
  get(): Promise<{ ukcToken?: string; ukcMetro?: string }>;
  onChange(listener: () => void): void;
}

export async function openSettings(
  bb: Pick<BbPluginApi, "settings" | "storage">,
): Promise<SettingsStore> {
  const { kv } = bb.storage;
  const tokenPath = (mode: BastionMode) =>
    join(bb.storage.experimental_directory(), TOKEN_FILES[mode]);
  const readToken = (mode: BastionMode) =>
    readFile(tokenPath(mode), "utf8").catch(() => "");
  const writeToken = (mode: BastionMode, token: string) =>
    writeFile(tokenPath(mode), token, { mode: 0o600 });

  const stored = await kv.get<unknown>(SETTINGS_KEY);
  const formIsOld = stored === undefined;
  let form: ConnectionForm;
  let settings: PluginSettings;
  if (formIsOld) {
    const legacy = bb.settings.define(LEGACY_DESCRIPTORS);
    const values = await legacy.get();
    form = legacy;
    settings = fromLegacy(values);
    await writeToken(settings.mode, values.bastionToken?.trim() ?? "");
    await kv.set(SETTINGS_KEY, settings);
  } else {
    form = bb.settings.define(SETTING_DESCRIPTORS);
    settings = parseSettings(stored);
  }
  if ((await readToken("managed")) === "") {
    await writeToken("managed", randomBytes(32).toString("base64url"));
  }

  return {
    formIsOld,
    settings: () => settings,
    async connection() {
      const { ukcToken = "", ukcMetro = "" } = await form.get();
      const bastionToken = await readToken(settings.mode);
      return { ukcToken, ukcMetro, bastionToken };
    },
    async update({ bastionToken, ...patch }) {
      const { mode } = settings;
      const modeChanges = patch.mode !== undefined && patch.mode !== mode;
      settings = parseSettings({
        ...settings,
        ...(modeChanges ? { bastionUrl: "" } : {}),
        ...patch,
      });
      await kv.set(SETTINGS_KEY, settings);
      if (modeChanges && mode === "external") await writeToken(mode, "");
      if (bastionToken !== undefined && bastionToken.trim() !== "") {
        await writeToken(settings.mode, bastionToken.trim());
      }
    },
    onConnectionChange(listener) {
      form.onChange(listener);
    },
  };
}
