import { T, Var, useGT, msg } from "gt-react-native";
import { m } from "../../i18n/messages";
import { useState } from "react";
import { Alert, TextInput, View } from "react-native";
import type { ClientUsageInput, ClientUsageSection, EnvironmentId } from "@t3tools/contracts";
import {
  clientUsageCsv,
  clientUsageMonth,
  clientUsagePresets,
  clientUsageWindow,
  customClientUsageWindow,
  type ClientUsagePreset,
} from "@t3tools/shared/clientUsage";
import { formatCount, formatUsd } from "@t3tools/shared/usageFormat";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { serverEnvironment } from "../../state/server";
import type { EnvironmentUsageStatus } from "../../state/usage";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";

async function exportMonth(section: ClientUsageSection, month: string) {
  const { clientName } = section;
  const shared = await shareGeneratedAttachment({
    bytes: new TextEncoder().encode(clientUsageCsv(section)),
    attachment: { name: clientName + "-" + month + ".csv", mimeType: "text/csv" },
    signal: new AbortController().signal,
  }).catch(() => false);
  if (!shared) Alert.alert(m(msg("Could not export usage")));
}

function Report({
  environmentId,
  input,
  visible,
}: {
  environmentId: EnvironmentId;
  input: ClientUsageInput;
  visible: boolean;
}) {
  const gt = useGT();
  const cost = (usd: number | null) => (usd === null ? gt`Unpriced` : formatUsd(usd));
  const result = useAtomValueWhileVisible(
    serverEnvironment.clientUsage({ environmentId, input }),
    visible,
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  if (result._tag !== "Success")
    return (
      <Text>{result._tag === "Failure" ? gt`Could not read client usage.` : gt`Loading…`}</Text>
    );
  const month = input.sinceDay.slice(0, 7);
  const fullMonth =
    input.sinceDay.endsWith("-01") && clientUsageMonth(month)?.untilDay === input.untilDay;
  return (
    <>
      <Text className="text-xs">
        <T>
          Estimated API value at <Var>{result.value.ratesAsOf}</Var> standard rates. Billing is
          inferred from the current provider login. Actual charges may differ.
        </T>
      </Text>
      {result.value.sections.map((section) => {
        const { clientName } = section;
        const key = JSON.stringify([section.projectId, section.sectionId]);
        return (
          <View key={key} className="gap-1">
            <Button
              tone="text"
              label={clientName}
              onPress={() => setExpanded(expanded === key ? null : key)}
            />
            <Text>
              <T>
                <Var>{formatCount(section.tokens)}</Var> tokens ·{" "}
                <Var>{cost(section.estimatedCostUsd)}</Var>
              </T>
              {" · "}
              {section.chatCount === 1 ? (
                <T>1 chat</T>
              ) : (
                <T>
                  <Var>{section.chatCount}</Var> chats
                </T>
              )}
            </Text>
            {expanded === key && (
              <>
                {section.rows.map((row) => (
                  <Text
                    key={JSON.stringify([row.billing, row.provider, row.model])}
                    className="text-sm"
                  >
                    {row.billing} · {row.provider} · {row.model}
                    {"\n"}
                    <T>
                      <Var>{formatCount(row.tokens)}</Var> tokens ·{" "}
                      <Var>{cost(row.estimatedCostUsd)}</Var>
                    </T>
                  </Text>
                ))}
                {section.incompleteTurns > 0 && (
                  <Text>
                    <T>
                      <Var>{section.incompleteTurns}</Var> partial or missing turns
                    </T>
                  </Text>
                )}
                {section.unpricedTokens > 0 && (
                  <Text>
                    <T>
                      <Var>{formatCount(section.unpricedTokens)}</Var> tokens excluded from cost
                    </T>
                  </Text>
                )}
                {fullMonth && section.rows.length > 0 && (
                  <Button
                    size="compact"
                    label={gt`Export CSV · ${{ month }}`}
                    onPress={() => void exportMonth(section, month)}
                  />
                )}
              </>
            )}
          </View>
        );
      })}
    </>
  );
}

export function ClientUsage({
  environments,
  visible,
}: {
  environments: readonly EnvironmentUsageStatus[];
  visible: boolean;
}) {
  const gt = useGT();
  const [preset, setPreset] = useState<ClientUsagePreset>("This month");
  const [custom, setCustom] = useState<{ sinceDay: string; untilDay: string }>(() =>
    clientUsageWindow("This month"),
  );
  const input =
    preset === "Custom"
      ? customClientUsageWindow(custom.sinceDay, custom.untilDay)
      : clientUsageWindow(preset);
  return (
    <View className="gap-3">
      <SegmentedControl
        options={clientUsagePresets.map((value, i) => ({
          value,
          label: [gt`Week`, gt`Month`, gt`Last month`, gt`Custom`][i]!,
          accessibilityLabel: value,
        }))}
        selected={preset}
        onSelect={setPreset}
      />
      {preset === "Custom" && (
        <>
          <Text>
            <T>From and through (YYYY-MM-DD)</T>
          </Text>
          <TextInput
            accessibilityLabel={gt`From`}
            className="text-foreground"
            value={custom.sinceDay}
            onChangeText={(sinceDay) => setCustom({ ...custom, sinceDay })}
          />
          <TextInput
            accessibilityLabel={gt`Through`}
            className="text-foreground"
            value={custom.untilDay}
            onChangeText={(untilDay) => setCustom({ ...custom, untilDay })}
          />
        </>
      )}
      {input ? (
        <>
          <Text>
            <T>
              <Var>{input.sinceDay}</Var> through <Var>{input.untilDay}</Var> · Central time ·
              Includes helpers
            </T>
          </Text>
          {environments.length === 0 && (
            <Text>
              <T>Select an environment.</T>
            </Text>
          )}
          {environments.map((env) => (
            <View key={env.environmentId} className="gap-2">
              <Text className="font-semibold">{env.label}</Text>
              {env.isConnected ? (
                <Report environmentId={env.environmentId} input={input} visible={visible} />
              ) : (
                <Text>
                  <T>Disconnected</T>
                </Text>
              )}
            </View>
          ))}
        </>
      ) : (
        <Text>
          <T>Enter a valid date range.</T>
        </Text>
      )}
    </View>
  );
}
