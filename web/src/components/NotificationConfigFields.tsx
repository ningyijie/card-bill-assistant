import { MinusCircleOutlined, PlusOutlined } from '../skins/icons';
import BarkSoundSelect from './BarkSoundSelect';
import { Alert, Button, Checkbox, Col, Collapse, Form, Input, Row, Select, Space, Typography } from 'antd';
import type { NotificationProviderDefinition, NotificationProviderField } from '../api/types';

type PathPart = string | number;

export type NotificationConfigValue = Record<string, unknown>;

function path(prefix: PathPart[], key: string): PathPart[] {
  return [...prefix, key];
}

export function defaultNotificationConfig(provider: NotificationProviderDefinition): NotificationConfigValue {
  if (provider.configMode === 'custom-http') {
    return {
      method: 'POST',
      url: '',
      parameters: [
        { key: 'title', value: '{{title}}' },
        { key: 'body', value: '{{body}}' },
      ],
      queryParams: [],
      headers: [],
      bodyType: 'json',
      bodyTemplate: '',
    };
  }
  if (provider.type === 'ntfy') return { serverUrl: 'https://ntfy.sh' };
  if (provider.type === 'gotify') return { priority: '5' };
  return {};
}

function KeyValueEditor({
  name,
  label,
  keyPlaceholder,
  valuePlaceholder,
}: {
  name: PathPart[];
  label: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
}) {
  return (
    <Form.Item label={label} className="notification-pair-list">
      <Form.List name={name}>
        {(fields, { add, remove }) => (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {fields.map((field) => (
              <div className="notification-pair-row" key={field.key}>
                <Form.Item
                  name={[field.name, 'key']}
                  rules={[{ required: true, message: '请输入名称' }]}
                  noStyle
                >
                  <Input placeholder={keyPlaceholder} />
                </Form.Item>
                <Form.Item name={[field.name, 'value']} noStyle>
                  <Input placeholder={valuePlaceholder} />
                </Form.Item>
                <Button
                  type="text"
                  danger
                  aria-label={`删除${label}`}
                  icon={<MinusCircleOutlined />}
                  onClick={() => remove(field.name)}
                />
              </div>
            ))}
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ key: '', value: '' })}>
              添加{label}
            </Button>
          </Space>
        )}
      </Form.List>
    </Form.Item>
  );
}

function CustomHttpFields({ prefix }: { prefix: PathPart[] }) {
  return (
    <>
      <Row gutter={16}>
        <Col xs={24} lg={7}>
          <Form.Item name={path(prefix, 'method')} label="请求方法" rules={[{ required: true }]}>
            <Select options={['GET', 'POST', 'PUT', 'PATCH'].map((value) => ({ value, label: value }))} />
          </Form.Item>
        </Col>
        <Col xs={24} lg={17}>
          <Form.Item
            name={path(prefix, 'url')}
            label="请求 URL"
            rules={[
              { required: true, message: '请输入请求 URL' },
              {
                validator: async (_rule, value: unknown) => {
                  if (!value) return;
                  try {
                    const rendered = String(value).replace(/{{\s*[A-Za-z][A-Za-z0-9]*\s*}}/g, 'preview');
                    if (!['http:', 'https:'].includes(new URL(rendered).protocol)) throw new Error();
                  } catch {
                    throw new Error('请求 URL 格式不正确');
                  }
                },
              },
            ]}
          >
            <Input type="url" placeholder="https://example.com/webhook" />
          </Form.Item>
        </Col>
      </Row>

      <KeyValueEditor
        name={path(prefix, 'parameters')}
        label="基础参数"
        keyPlaceholder="参数名"
        valuePlaceholder="参数值，例如 {{title}}"
      />

      <Collapse
        ghost
        className="notification-advanced-collapse"
        items={[{
          key: 'advanced',
          label: '高级设置',
          children: (
            <>
              <Alert
                type="info"
                showIcon
                title="可用占位符"
                description="{{title}} 标题、{{body}} 正文、{{group}} 分组、{{count}} 数量、{{appName}} 应用名。GET 的基础参数放入查询串，其他方法默认组成请求正文。"
                style={{ marginBottom: 16 }}
              />
              <Row gutter={16}>
                <Col xs={24} lg={12}>
                  <KeyValueEditor
                    name={path(prefix, 'queryParams')}
                    label="查询参数"
                    keyPlaceholder="查询参数名"
                    valuePlaceholder="查询参数值"
                  />
                </Col>
                <Col xs={24} lg={12}>
                  <KeyValueEditor
                    name={path(prefix, 'headers')}
                    label="请求头"
                    keyPlaceholder="请求头名称"
                    valuePlaceholder="请求头值"
                  />
                </Col>
              </Row>
              <Form.Item name={path(prefix, 'bodyType')} label="正文类型">
                <Select
                  options={[
                    { value: 'json', label: 'JSON' },
                    { value: 'form', label: '表单' },
                    { value: 'text', label: '纯文本' },
                    { value: 'none', label: '无正文' },
                  ]}
                />
              </Form.Item>
              <Form.Item
                name={path(prefix, 'bodyTemplate')}
                label="正文模板"
                extra="留空时由基础参数自动生成正文；填写后使用模板内容。JSON 模板必须是有效 JSON，占位符写在字符串值中。"
              >
                <Input.TextArea
                  autoSize={{ minRows: 4, maxRows: 12 }}
                  placeholder={'例如：{\n  "title": "{{title}}",\n  "content": "{{body}}"\n}'}
                />
              </Form.Item>
            </>
          ),
        }]}
      />
    </>
  );
}

function DetailOrigin({ value, onChange, id }: { value?: string; onChange?: (value: string) => void; id?: string }) {
  return <>
    <Input id={id} type="url" value={value ?? ''} onChange={e => onChange?.(e.target.value)}
      autoComplete="off" placeholder="https://nas.example.com" allowClear maxLength={300} />
    <Button type="link" size="small" onClick={() => onChange?.(window.location.origin)}>使用当前地址</Button>
    <div className="notification-field-note">填写手机能打开的小管家地址，点通知即可查看明细。该地址会随通知发给 Bark，明细在小管家加密保留 30 天。留空关闭跳转。</div>
  </>;
}

export function NotificationConfigFields({
  provider,
  prefix,
  testAlarm,
}: {
  provider: NotificationProviderDefinition;
  prefix: PathPart[];
  testAlarm?: () => void;
}) {
  if (provider.configMode === 'custom-http') return <CustomHttpFields prefix={prefix} />;

  const alarms = provider.fields.find((field) => field.type === 'bark-alarms');
  const basicFields = provider.fields.filter((field) => !field.advanced && field !== alarms);
  const advancedFields = provider.fields.filter((field) => field.advanced);

  const renderFields = (fields: NotificationProviderField[]) => (
    <Row gutter={16}>
      {fields.map((field) => (
        <Col xs={24} lg={fields.length > 1 ? 12 : 24} key={field.key}>
          <Form.Item
            name={path(prefix, field.key)}
            label={field.label}
            tooltip={field.description}
            rules={[
              ...(field.required ? [{ required: true, message: `请输入${field.label}` }] : []),
              ...(field.type === 'url' ? [{ type: 'url' as const, message: `${field.label}格式不正确` }] : []),
            ]}
          >
            {provider.type === 'bark' && field.key === 'detailOrigin' ? (
              <DetailOrigin />
            ) : field.type === 'bark-sound' ? (
              <BarkSoundSelect options={field.options ?? []} />
            ) : field.type === 'password' ? (
              <Input.Password placeholder={field.placeholder} autoComplete="new-password" />
            ) : field.type === 'select' ? (
              <Select
                allowClear
                options={field.options ?? []}
                placeholder={field.placeholder}
              />
            ) : (
              <Input type={field.type === 'url' ? 'url' : 'text'} placeholder={field.placeholder} />
            )}
          </Form.Item>
        </Col>
      ))}
    </Row>
  );

  return (
    <>
      {renderFields(basicFields)}
      {alarms && <Collapse className="bark-alarms" items={[{
        key: 'alarms', label: alarms.label, forceRender: true,
        extra: <Form.Item noStyle shouldUpdate>{({ getFieldValue }) => {
          const count = getFieldValue(path(prefix, alarms.key))?.length;
          return <Typography.Text type="secondary">{count ? '已选 ' + count + ' 项' : '未开启'}</Typography.Text>;
        }}</Form.Item>,
        children: <>
          <Form.Item name={path(prefix, alarms.key)} noStyle>
            <Checkbox.Group aria-label={alarms.label} options={alarms.options} />
          </Form.Item>
          <div className="notification-field-note">
            仅改变已有提醒的铃声，不新增提醒。请在 iPhone 允许 Bark 发送重要警报。勾选的事项会响约 30 秒，静音时也会响铃。
          </div>
          {testAlarm && <Button size="small" onClick={testAlarm}>测试长铃（约 30 秒）</Button>}
        </>,
      }]} />}
      {advancedFields.length > 0 && (
        <Collapse
          ghost
          className="notification-advanced-collapse"
          items={[{
            key: 'advanced',
            label: '高级设置',
            forceRender: true,
            children: renderFields(advancedFields),
          }]}
        />
      )}
      {provider.fields.length === 0 && (
        <Typography.Text type="secondary">此渠道没有额外配置项。</Typography.Text>
      )}
    </>
  );
}
