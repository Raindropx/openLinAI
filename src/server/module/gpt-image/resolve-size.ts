import { geminiImageCapabilities } from '../../../shared/gemini'
import {
  resolveImageResolution,
  type ResolvedImageResolution,
} from '../../../shared/image-resolutions'
import { usesLaoZhangImages } from '../../../shared/laozhang'
import {
  isSpicyNanoBanana3,
  SPICY_NANO_BANANA_3_EDIT,
} from '../../../shared/spicyapi'
import type { GptImageEndpoint } from '../../common/config'
import { getVeniceModel } from '../venice/models'
import {
  getAPIMartModelProperties,
  resolveAPIMartResolution,
} from './apimart-api'
import type { GptImageSize } from './enum'
import { resolveLaoZhangImageSize } from './laozhang-api'
import {
  getOpenRouterImageModel,
  resolveOpenRouterResolution,
} from './openrouter-image'
import { getSpicyModel, resolveSpicyImageResolution } from './spicyapi-api'

export async function resolveEndpointImageSize(
  endpoint: GptImageEndpoint,
  options: {
    size: GptImageSize
    hasImages?: boolean
    outputFormat?: string
  },
): Promise<ResolvedImageResolution | undefined> {
  const { size, hasImages = false, outputFormat } = options
  if (size !== '4k') return undefined

  try {
    if (endpoint.engine === 'gemini-images') {
      if (outputFormat === 'svg') return undefined
      const model = hasImages
        ? endpoint.editModel || endpoint.model
        : endpoint.model
      return resolveImageResolution(size, geminiImageCapabilities(model).sizes)
    }

    if (usesLaoZhangImages(endpoint)) {
      const model = hasImages
        ? endpoint.editModel || endpoint.model
        : endpoint.model
      return resolveLaoZhangImageSize(model, size, outputFormat)
    }

    switch (endpoint.engine) {
      case 'spicyapi-images': {
        if (endpoint.spicyResolution || outputFormat === 'svg') return undefined
        const model = hasImages
          ? endpoint.editModel ||
            (isSpicyNanoBanana3(endpoint.model)
              ? SPICY_NANO_BANANA_3_EDIT
              : endpoint.model)
          : endpoint.model
        const record = await getSpicyModel(
          endpoint.baseURL,
          endpoint.apiKey,
          model,
        )
        return resolveSpicyImageResolution(record, size, false)
      }
      case 'apimart-images': {
        const model = hasImages
          ? endpoint.editModel || endpoint.model
          : endpoint.model
        const properties = await getAPIMartModelProperties({
          apiKey: endpoint.apiKey,
          baseURL: endpoint.baseURL,
          model,
        })
        return resolveAPIMartResolution(properties, size)
      }
      case 'openrouter-images': {
        const capability = await getOpenRouterImageModel({
          apiKey: endpoint.apiKey,
          baseURL: endpoint.baseURL,
          model: endpoint.model,
        })
        return resolveOpenRouterResolution(capability, size)
      }
      case 'venice-images': {
        const model = hasImages ? endpoint.editModel : endpoint.model
        if (!model) return undefined
        const catalogModel = await getVeniceModel({
          type: hasImages ? 'inpaint' : 'image',
          model,
          baseURL: endpoint.baseURL,
          apiKey: endpoint.apiKey,
        })
        return resolveImageResolution(
          size,
          catalogModel.model_spec?.constraints?.resolutions,
        )
      }
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}
