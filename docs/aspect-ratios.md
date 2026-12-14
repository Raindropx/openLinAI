# 4:5 竖图与 5:4 横图支持情况

2026-12-14 核对了项目预设、公开文档和可匿名读取的模型目录。下表记录的是请求参数的支持情况。未提交付费任务，服务商实际返回的像素尺寸可能与请求不同。

## 图片

| 端点或模型 | 两种比例 | 请求方式与限制 |
| --- | --- | --- |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/image-generation)、[老张 Nano Banana](https://docs.laozhang.ai/api-capabilities/nano-banana-3-image) | 支持 | 原生 `imageConfig.aspectRatio`。位图拆层沿用原图，不传比例。 |
| [SpicyAPI Nano Banana 3](https://spicyapi.ai/models/nano-banana-3)、[Seedream 5.0 Flash](https://spicyapi.ai/models/seedream-5-0-flash)、[Qwen Image 2.1 LoRA](https://spicyapi.ai/models/qwen-image-2-1-lora) | 支持 | 按生成、编辑或分层 SVG 模型的 `input.aspect_ratio` 校验。 |
| [APImart GPT Image 2](https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation)、[Nano Banana 2](https://docs.apimart.ai/en/api-reference/images/gemini-3.1-flash/generation) | 支持 | `size` 传比例，`resolution` 传档位。其他模型按目录校验。 |
| [OpenRouter Images](https://openrouter.ai/api/v1/images/models) | 视模型而定 | 预设 Gemini 3.1 Flash Image 支持。目录中 67 个模型有 49 个同时列出两种比例。未声明所选比例时停止提交。 |
| [Venice 生成](https://api.venice.ai/api/v1/models?type=image)和[编辑](https://api.venice.ai/api/v1/models?type=inpaint) | 视模型而定 | GPT Image 2、Seedream V5 Pro 及对应编辑模型均支持。生成目录 15/54、编辑目录 16/39 明列两种比例。另有部分生成模型可传宽高。无法指定时停止提交。 |
| [老张 GPT Image 2](https://docs.laozhang.ai/api-capabilities/gpt-image-2)、[2.5](https://docs.laozhang.ai/api-capabilities/gpt-image-2-5)、[2.6](https://docs.laozhang.ai/api-capabilities/gpt-image-2-6) | 视线路而定 | 旧版 `gpt-image-2` 按次线路不接受尺寸，禁用两项。VIP、官转等可指定尺寸的线路按像素请求。GPT 原生 GIF 仍使用自动尺寸。 |
| [老张 Seedream](https://docs.laozhang.ai/api-capabilities/seedream-image) | 支持 | 按像素面积和模型档位计算宽高。 |
| [老张 Grok Imagine Image 2.0](https://docs.laozhang.ai/api-capabilities/grok-imagine-image) | 不支持 | 15 个固定比例均不含这两项。 |
| [OpenAI Images](https://developers.openai.com/api/docs/guides/image-generation) | 视模型而定 | GPT Image 2 系列按像素请求。GPT Image 1、1 Mini、1.5 和 DALL·E 2/3 使用固定尺寸，禁用两项。 |
| [NovelAI](https://docs.novelai.net/en/image/) | 按宽高请求 | 通用图片表单按 64 像素对齐。NovelAI Studio 保留手动宽高。 |
| OpenLux、DragonAPI、Pollinations、其他兼容 Images 端点 | 已适配传参 | 使用 `size=宽x高`。实际支持取决于中转及模型。[DragonAPI 的比例表](https://docs.dragon3api.com/model/image-gpt-image-2-generation)对应异步 `/v1/videos`，无法据此确认当前 Images 线路。 |
| Chat Completions | 已适配传参 | 使用 `image_config.aspect_ratio`，兼容服务可能忽略此字段。 |

图片表单按实际生成或编辑模型显示选项。首张参考图自动匹配时跳过已禁用项。动态目录只在提交时校验，切换端点后如有冲突，需重新选择支持的比例。

| 4:5 请求宽高（5:4 交换宽高） | 1K | 2K | 4K |
| --- | --- | --- | --- |
| 通用 GPT Image 和老张 GPT Image 可设尺寸线路 | 1024×1280 | 1600×2000 | 2560×3200 |
| 老张 Seedream（限模型可用档位） | 896×1120 | 1792×2240 | 3648×4560 |
| NovelAI 通用表单 | 768×960 | 1280×1600 | 1536×1920 |

## 视频

- 新建本地 ComfyUI 预设和 [Civitai H3 Comfy](https://orchestration.civitai.com/openapi/v2-consumers.json) 支持按宽高映射。为保持精确比例并对齐 32 像素，720p 映射为 768×960，480p 映射为 512×640，横向交换宽高。工作流需映射比例或宽高，既有端点的自定义选项保持原样。
- [Venice](https://api.venice.ai/api/v1/models?type=video) 的 HappyHorse 1.1 文生视频和参考生视频列出了两种比例，图生视频未列出。[OpenRouter](https://openrouter.ai/api/v1/videos/models) 本次返回的 33 个视频模型均未列出。SpicyAPI、OpenRouter 和 Venice 按所选模型目录显示。
- 其余固定比例预设未统一扩充。自定义 OpenAI 兼容视频端点仅在用户配置这两项后发送 720×900 或 900×720，需服务端接受该尺寸。

本地复核可运行 `pnpm exec tsx scripts/test-image-ratios.ts` 和 `pnpm exec tsx scripts/test-video-endpoints.ts`。
