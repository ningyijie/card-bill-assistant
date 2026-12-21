import { AppstoreOutlined, BellOutlined, InfoCircleOutlined, SafetyOutlined } from '../skins/icons';

export const settingsSections = [
  { key: 'notifications', hint: '推送渠道、逾期提醒', title: '通知提醒', short: '通知', Icon: BellOutlined },
  { key: 'security', hint: '登录密码、安全 PIN', title: '账号安全', short: '安全', Icon: SafetyOutlined },
  { key: 'appearance', hint: '皮肤、文字大小', title: '主题外观', short: '外观', Icon: AppstoreOutlined },
  { key: 'about', hint: '检查更新、版本信息', title: '关于系统', short: '关于', Icon: InfoCircleOutlined },
] as const;

export function settingsPath(key: typeof settingsSections[number]['key']) {
  return key === 'notifications' ? '/settings' : '/settings?section=' + key;
}
