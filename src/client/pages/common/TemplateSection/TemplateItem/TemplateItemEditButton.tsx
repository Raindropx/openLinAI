import { EditOutlined } from '@ant-design/icons'
import { Button, Form, message, Modal, Tooltip } from 'antd'
import { hc } from 'hono/client'
import { useState } from 'react'
import type { AppType } from '../../../../../server'
import { TaskTemplate } from '../../../../../server/common/template-manager'
import {
  resolveImageEndpointId,
  useEnabledImageEndpoints,
} from '../../../../hooks/useEnabledImageEndpoints'
import { useLocalSetting } from '../../../../hooks/useLocalSetting'
import { useTemplates } from '../../../../hooks/useTemplates'
import { t, useAppLanguage } from '../../../../i18n'
import { TemplateFormFields } from '../TemplateForm/TemplateFormItems'

const client = hc<AppType>('/')

interface TemplateEditButtonProps {
  template: TaskTemplate
}

function TemplateEditDialog({
  template,
  open,
  onClose,
}: {
  template: TaskTemplate
  open: boolean
  onClose: () => void
}) {
  useAppLanguage()

  const [submitting, setSubmitting] = useState(false)
  const [imageUrls, setImageUrls] = useState<string[]>([])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [form] = Form.useForm()
  const { refresh } = useTemplates({ manual: true })
  const endpoints = useEnabledImageEndpoints()
  const { gptImageSettings } = useLocalSetting()

  const handleOpenChange = (visible: boolean) => {
    if (!visible) return
    form.setFieldValue('gptImageOptions', template.gptImageOptions || {})
    form.setFieldsValue({
      title: template.title,
      endpointId: resolveImageEndpointId(
        endpoints,
        template.endpointId,
        gptImageSettings.selectedEndpointId,
        gptImageSettings.defaultEndpointId,
      ),
      prompt: template.prompt,
      aspectRatio: template.aspectRatio || '1:1',
      injectAspectRatio: template.injectAspectRatio,
      gpt2QualityOptimization: template.gpt2QualityOptimization,
      folder: template.folder,
      n: template.n || 1,
    })
    setImageUrls(template.images || [])
  }

  const handleClose = () => {
    onClose()
    form.resetFields()
  }

  const handleFinish = async (values: any) => {
    setSubmitting(true)
    try {
      const res = await client.api.template[':id'].$put({
        param: { id: template.id },
        json: {
          ...values,
          images: imageUrls,
        },
      })
      const json = await res.json()
      if (json.success) {
        message.success(t('更新成功'))
        refresh()
        handleClose()
      } else {
        message.error(t(json.error || '') || t('更新失败'))
      }
    } catch {
      message.error(t('请求失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveAs = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)
      const res = await client.api.template.$post({
        json: {
          ...values,
          usageType: template.usageType,
          images: imageUrls,
        },
      })
      const json = await res.json()
      if (json.success) {
        message.success(t('另存成功'))
        refresh()
        handleClose()
      } else {
        message.error(t(json.error || '') || t('另存失败'))
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'errorFields' in error) {
        // Validation failed, do nothing
      } else {
        message.error(t('请求失败'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title={t('编辑模板')}
      open={open}
      onCancel={handleClose}
      afterOpenChange={handleOpenChange}
      footer={() => (
        <div className="flex justify-between">
          <Button
            key="saveAs"
            onClick={handleSaveAs}
            loading={submitting}
            disabled={uploadingCount > 0}
          >
            {t('另存')}
          </Button>
          <div className="flex gap-4">
            <Button key="cancel" onClick={handleClose}>
              {t('取消')}
            </Button>
            <Button
              key="submit"
              type="primary"
              onClick={() => form.submit()}
              loading={submitting}
              disabled={uploadingCount > 0}
            >
              {t('保存')}
            </Button>
          </div>
        </div>
      )}
      destroyOnHidden
      width={600}
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={handleFinish}
        className="mt-4"
      >
        <TemplateFormFields
          form={form}
          imageUrls={imageUrls}
          setImageUrls={setImageUrls}
          setUploadingCount={setUploadingCount}
        />
      </Form>
    </Modal>
  )
}

export function TemplateEditButton({ template }: TemplateEditButtonProps) {
  useAppLanguage()

  const [open, setOpen] = useState(false)
  const [everOpened, setEverOpened] = useState(false)

  return (
    <>
      <Tooltip title={t('编辑模板')}>
        <Button
          type="text"
          icon={<EditOutlined />}
          onClick={() => {
            setEverOpened(true)
            setOpen(true)
          }}
          className="hover:text-blue-600!"
        />
      </Tooltip>
      {everOpened && (
        <TemplateEditDialog
          template={template}
          open={open}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
