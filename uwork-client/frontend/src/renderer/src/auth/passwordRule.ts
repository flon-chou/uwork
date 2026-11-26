export const PASSWORD_RULE_TEXT = "至少 10 个字符，不能是纯数字或纯字母";

export function passwordProblems(value: string): string[] {
  const problems: string[] = [];
  if (value.length < 10) problems.push("至少 10 个字符");
  if (/^[0-9]+$/.test(value)) problems.push("不能是纯数字");
  if (/^[a-zA-Z]+$/.test(value)) problems.push("不能是纯字母");
  return problems;
}
