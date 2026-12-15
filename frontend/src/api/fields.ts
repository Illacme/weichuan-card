import http from './request'

// P2 自定义字段：定义与值都是租户自己的行，行业包只负责首次补定义。
// 端上只消费这些字段，不读行业包清单——包改版不能覆盖客户已填的值。

export type FieldType = 'text' | 'single_select' | 'multi_select' | 'date' | 'number'
export type FieldScope = 'company' | 'employee'

export interface FieldDef {
  id: number
  key: string
  label: string
  type: FieldType
  scope: FieldScope
  options: string[]
  sort: number
  createdAt: string
}

// 值的实际形状随字段类型变化（多选是数组，其余是字符串）。
// 这里故意用 any：端上表单直接 v-model 到槽位，强类型联合会让每个输入控件都报错，
// 而真正的类型收口在后端 customfield.ValidateValue。
export type FieldValues = Record<string, any>

export interface FieldPayload {
  key?: string
  label: string
  type: FieldType
  scope: FieldScope
  options: string[]
  sort: number
}

export interface ValuePayload {
  scope: FieldScope
  staffId?: number
  values: FieldValues
}

export function listFields(): Promise<FieldDef[]> {
  return http.get('/admin/fields').then((r: any) => (r.data ?? []) as FieldDef[])
}

export function createField(payload: FieldPayload): Promise<{ fieldKey: string }> {
  return http.post('/admin/fields', payload).then((r: any) => r.data as { fieldKey: string })
}

export function updateField(id: number, payload: Pick<FieldPayload, 'label' | 'options' | 'sort'>): Promise<unknown> {
  return http.put(`/admin/fields/${id}`, payload)
}

export function deleteField(id: number): Promise<unknown> {
  return http.delete(`/admin/fields/${id}`)
}

export function getFieldValues(scope: FieldScope, staffId?: number): Promise<FieldValues> {
  const query: Record<string, string | number> = { scope }
  if (scope === 'employee') query.staffId = staffId || 0
  return http.get('/admin/fields/values', { params: query }).then((r: any) => (r.data ?? {}) as FieldValues)
}

export function saveFieldValues(payload: ValuePayload): Promise<{ saved: number }> {
  return http.put('/admin/fields/values', payload).then((r: any) => r.data as { saved: number })
}
