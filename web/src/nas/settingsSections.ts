import { AppstoreOutlined, BellOutlined, InfoCircleOutlined, SafetyOutlined } from '../skins/icons';

export const settingsSections = [
  { key: 'notifications', title: '通知提醒', short: '通知', Icon: BellOutlined },
  { key: 'security', title: '账号安全', short: '安全', Icon: SafetyOutlined },
  { key: 'appearance', title: '主题外观', short: '外观', Icon: AppstoreOutlined },
  { key: 'about', title: '关于系统', short: '关于', Icon: InfoCircleOutlined },
] as const;

export function settingsPath(key: typeof settingsSections[number]['key']) {
  return key === 'notifications' ? '/settings' : '/settings?section=' + key;
}
