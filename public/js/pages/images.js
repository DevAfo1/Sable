// Image generation with OpenAI's Images API (DALL-E 3).
// Nothing is stored on Sable's servers: each generated image is returned to
// the browser and can be downloaded from there.
import { api } from '../api.js'
import { h, icon, toast } from '../ui.js'
import { workspaceShell } from '../shell.js'

const MAX_PROMPT = 2000

export function imagesPage() {
  const prompt = h('textarea', { class: 'input', id: 'image-prompt', rows: '4', maxlength: String(MAX_PROMPT), placeholder: 'A quiet watercolour of a lantern on a rainy street…' })
  const size = h('select', { class: 'input', id: 'image-size' },
    h('option', { value: '1024x1024' }, 'Square (1024×1024)'),
    h('option', { value: '1024x1792' }, 'Portrait (1024×1792)'),
    h('option', { value: '1792x1024' }, 'Landscape (1792×1024)'),
  )
  const quality = h('select', { class: 'input', id: 'image-quality' },
    h('option', { value: 'standard' }, 'Standard'),
    h('option', { value: 'hd' }, 'HD'),
  )
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true })
  const submit = h('button', { class: 'btn btn-primary btn-lg', type: 'button' }, 'Generate image', icon('sparkles', 17))
  const result = h('div', { class: 'image-result', hidden: true })
  const setup = h('div', { class: 'notice notice-warn', hidden: true })

  submit.addEventListener('click', async () => {
    error.hidden = true
    setup.hidden = true
    if (!prompt.value.trim()) { error.textContent = 'Write a prompt for the image.'; error.hidden = false; prompt.focus(); return }
    submit.disabled = true
    submit.replaceChildren('Generating…')
    try {
      const data = await api('/api/images', { method: 'POST', body: { prompt: prompt.value, size: size.value, quality: quality.value } })
      const image = data.image
      result.replaceChildren(
        h('img', { src: image.dataUrl, alt: image.prompt, style: { maxWidth: '100%', borderRadius: '12px' } }),
        h('p', { class: 'hint', style: { marginTop: '8px' } }, image.prompt),
        h('a', { class: 'btn btn-secondary', href: image.dataUrl, download: 'sable-image.png' }, 'Download image'),
      )
      result.hidden = false
      toast('Image generated.', 'success')
    } catch (failure) {
      if (failure?.status === 503) {
        setup.replaceChildren(icon('lock', 17), h('div', null, h('strong', null, 'Image generation is not set up on this deployment. '), 'The operator needs to set OPENAI_API_KEY. Nothing is simulated in the meantime.'))
        setup.hidden = false
      } else {
        error.textContent = failure?.message || 'Could not generate the image.'
        error.hidden = false
      }
    } finally {
      submit.disabled = false
      submit.replaceChildren('Generate image', icon('sparkles', 17))
    }
  })

  const body = h('div', { class: 'page' },
    h('div', { class: 'page-inner narrow' },
      h('h1', null, 'Images'),
      h('p', { class: 'page-sub' }, 'Generate an image with OpenAI DALL·E 3. The operator must set OPENAI_API_KEY; images are never stored on Sable’s servers.'),
      setup,
      error,
      h('div', { class: 'field' }, h('label', { for: 'image-prompt' }, 'Prompt'), prompt),
      h('div', { class: 'field-row', style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } },
        h('div', { class: 'field', style: { flex: '1' } }, h('label', { for: 'image-size' }, 'Size'), size),
        h('div', { class: 'field', style: { flex: '1' } }, h('label', { for: 'image-quality' }, 'Quality'), quality),
      ),
      submit,
      result,
    ),
  )
  return workspaceShell({ active: 'images', title: 'Images', children: body })
}