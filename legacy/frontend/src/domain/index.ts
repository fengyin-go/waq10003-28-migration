import * as cpoint from './cpoint'
import * as leveling from './leveling'
import * as traverse_st from './traverse_st'
import * as gnss from './gnss'
import * as tsreading from './tsreading'
import * as benchmark from './benchmark'
import * as monument from './monument'
import * as adjustment from './adjustment'
import * as transform from './transform'
import * as errorbudget from './errorbudget'
import * as calibration from './calibration'
import * as observset from './observset'
import * as networkadj from './networkadj'
import * as datum from './datum'
import * as projection from './projection'
import * as sketchbook from './sketchbook'
import * as qacheck from './qacheck'
import * as datapack from './datapack'

const DOMAINS = {
  cpoint,
  leveling,
  traverse_st,
  gnss,
  tsreading,
  benchmark,
  monument,
  adjustment,
  transform,
  errorbudget,
  calibration,
  observset,
  networkadj,
  datum,
  projection,
  sketchbook,
  qacheck,
  datapack,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
