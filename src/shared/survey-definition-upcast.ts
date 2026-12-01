import type {
  LongTextSurveyQuestionVariant,
  MultiChoiceSurveyQuestionVariant,
  Rating5SurveyQuestionVariant,
  ShortTextSurveyQuestionVariant,
  SingleChoiceSurveyQuestionVariant,
  SurveyConfigV3,
  SurveyDefinitionV4,
  SurveyQuestion,
  SurveyQuestionGroup,
} from './survey-config.ts'

function questionToVariant(question: SurveyQuestion): SurveyQuestionGroup['variants'][number] {
  const common = {
    id: question.id,
    label: question.label,
    ...(question.help === undefined ? {} : { help: question.help }),
  }
  switch (question.type) {
    case 'short_text':
    case 'long_text':
      return {
        ...common,
        ...(question.placeholder === undefined ? {} : { placeholder: question.placeholder }),
      }
    case 'single_choice':
      return { ...common, options: structuredClone(question.options), allowOther: question.allowOther }
    case 'multi_choice':
      return { ...common, options: structuredClone(question.options), maxSelections: question.maxSelections }
    case 'rating_5':
      return { ...common, lowLabel: question.lowLabel, highLabel: question.highLabel }
  }
}

export function upcastV3ToV4(config: SurveyConfigV3): SurveyDefinitionV4 {
  const questionGroups = config.questions.map((question): SurveyQuestionGroup => {
    const common = {
      id: `g_${question.id.slice(2)}`,
      required: question.required,
      ...(question.role === undefined ? {} : { role: question.role }),
    }
    const variant = questionToVariant(question)
    switch (question.type) {
      case 'short_text':
        return { ...common, type: question.type, variants: [variant as ShortTextSurveyQuestionVariant] }
      case 'long_text':
        return { ...common, type: question.type, variants: [variant as LongTextSurveyQuestionVariant] }
      case 'single_choice':
        return { ...common, type: question.type, variants: [variant as SingleChoiceSurveyQuestionVariant] }
      case 'multi_choice':
        return { ...common, type: question.type, variants: [variant as MultiChoiceSurveyQuestionVariant] }
      case 'rating_5':
        return { ...common, type: question.type, variants: [variant as Rating5SurveyQuestionVariant] }
    }
  })

  return {
    version: 4,
    presetId: config.presetId,
    title: config.title,
    description: config.description,
    questionGroups,
    revision: config.revision,
  }
}
