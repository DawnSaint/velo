// 文件树纯函数工具的 vitest 用例(v0.5.1)。
//
// 测试范围:只测 treeUtils.ts 的纯函数(路径解析 / 名字过滤排序 / 命名校验 / 错误格式)。
// 不测 useTreeData / FileTree.vue 的 IO 与状态机 —— 那些走 FileTree.*.test.ts 的组件测。

import { describe, expect, it } from 'vitest'
import {
  basename,
  finalName,
  isHiddenExt,
  splitFileName,
  formatFsError,
  isAncestorOrSelf,
  isImageName,
  isVisible,
  parentDirOfPath,
  sortEntries,
  uniqueName,
  validateName,
} from '../Sidebar/treeUtils'
import type { DirEntry } from '@tauri-apps/plugin-fs'

function entry(name: string, isDir: boolean): DirEntry {
  return { name, isDirectory: isDir, isFile: !isDir, isSymlink: false } as DirEntry
}

describe('treeUtils', () => {
  describe('basename / parentDirOfPath', () => {
    it('双分隔符兼容 / 与 \\', () => {
      expect(basename('/a/b/c.md')).toBe('c.md')
      expect(basename('D:\\a\\b\\c.md')).toBe('c.md')
      expect(basename('plain.md')).toBe('plain.md')
      expect(parentDirOfPath('/a/b/c.md')).toBe('/a/b')
      expect(parentDirOfPath('D:\\a\\b\\c.md')).toBe('D:\\a\\b')
      expect(parentDirOfPath('plain.md')).toBe('plain.md')
    })
  })

  describe('isAncestorOrSelf', () => {
    it('等于自身 / 真后代 / 名字前缀不算', () => {
      expect(isAncestorOrSelf('/a', '/a')).toBe(true)
      expect(isAncestorOrSelf('/a', '/a/b')).toBe(true)
      expect(isAncestorOrSelf('/a', '/a/b/c')).toBe(true)
      expect(isAncestorOrSelf('/a', '/ab')).toBe(false)
      expect(isAncestorOrSelf('/a', '/ab/c')).toBe(false)
      expect(isAncestorOrSelf('D:\\a', 'D:\\a\\b')).toBe(true)
    })
  })

  describe('isImageName / isVisible', () => {
    it('图片扩展名识别', () => {
      expect(isImageName('a.png')).toBe(true)
      expect(isImageName('a.JPG')).toBe(true)
      expect(isImageName('a.txt')).toBe(false)
      expect(isImageName('noext')).toBe(false)
      expect(isImageName('.dotfile')).toBe(false) // 无 ext 部分
    })

    it('isVisible:.md / 图片 / 非隐藏目录通过;隐藏目录 / 其它文件过滤', () => {
      expect(isVisible(entry('a.md', false))).toBe(true)
      expect(isVisible(entry('a.png', false))).toBe(true)
      expect(isVisible(entry('subdir', true))).toBe(true)
      expect(isVisible(entry('.git', true))).toBe(false)
      expect(isVisible(entry('build.log', false))).toBe(false)
      expect(isVisible(entry('', false))).toBe(false)
    })
  })

  describe('sortEntries', () => {
    it('目录在前,中文按拼音排序', () => {
      const sorted = sortEntries([
        entry('b.md', false),
        entry('zdir', true),
        entry('a.md', false),
        entry('adir', true),
      ])
      expect(sorted.map(e => e.name)).toEqual(['adir', 'zdir', 'a.md', 'b.md'])
    })

    it('过滤掉不可见后排序', () => {
      const sorted = sortEntries([
        entry('a.md', false),
        entry('.git', true),
        entry('build.log', false),
      ])
      expect(sorted.map(e => e.name)).toEqual(['a.md'])
    })
  })

  describe('validateName', () => {
    it('空 / 点路径 / 禁用字符 / 同名冲突', () => {
      expect(validateName('', null, null)).toMatch(/不能为空/)
      expect(validateName('   ', null, null)).toMatch(/不能为空/)
      expect(validateName('.', null, null)).toMatch(/\. 或 \.\./)
      expect(validateName('..', null, null)).toMatch(/\. 或 \.\./)
      expect(validateName('a/b', null, null)).toMatch(/非法字符/)
      expect(validateName('a*b', null, null)).toMatch(/非法字符/)
      expect(validateName('a.md', new Set(['a.md', 'b.md']), null)).toMatch(/同名/)
      expect(validateName('a.md', new Set(['a.md', 'b.md']), 'a.md')).toBeNull() // ignoreName 跳过
      expect(validateName('c.md', new Set(['a.md', 'b.md']), null)).toBeNull()
    })

    it('siblingNames=null 时跳过同名检查(目录未加载)', () => {
      expect(validateName('a.md', null, null)).toBeNull()
    })
  })

  describe('finalName', () => {
    it('新建文件:拼 .md', () => {
      expect(finalName('foo', { kind: 'newFile' })).toBe('foo.md')
    })
    it('重命名文件:补回原后缀', () => {
      expect(finalName('foo', { kind: 'renameFile', ext: '.md' })).toBe('foo.md')
      expect(finalName('pic', { kind: 'renameFile', ext: '.png' })).toBe('pic.png')
    })
    it('目录:原值', () => {
      expect(finalName('foo', { kind: 'newDir' })).toBe('foo')
      expect(finalName('foo', { kind: 'renameDir' })).toBe('foo')
    })
  })

  describe('splitFileName / isHiddenExt', () => {
    it('拆主名与后缀', () => {
      expect(splitFileName('a.b.jpg')).toEqual({ stem: 'a.b', ext: '.jpg' })
      expect(splitFileName('note.md')).toEqual({ stem: 'note', ext: '.md' })
    })
    it('无后缀 / 点开头 / 点结尾不拆', () => {
      expect(splitFileName('README')).toEqual({ stem: 'README', ext: '' })
      expect(splitFileName('.md')).toEqual({ stem: '.md', ext: '' })
      expect(splitFileName('a.')).toEqual({ stem: 'a.', ext: '' })
    })
    it('仅 .md 隐藏(大小写不敏感)', () => {
      expect(isHiddenExt('.md')).toBe(true)
      expect(isHiddenExt('.MD')).toBe(true)
      expect(isHiddenExt('.markdown')).toBe(false)
      expect(isHiddenExt('.png')).toBe(false)
    })
  })

  describe('formatFsError', () => {
    it('Error / string / 对象都拼前缀', () => {
      expect(formatFsError(new Error('boom'), '失败')).toBe('失败:boom')
      expect(formatFsError('raw msg', '失败')).toBe('失败:raw msg')
      expect(formatFsError({ code: 42 }, '失败')).toBe('失败:{"code":42}')
    })
  })

  describe('uniqueName', () => {
    it('无冲突返回原名', () => {
      expect(uniqueName('foo.md', new Set(['bar.md', 'baz.md']))).toBe('foo.md')
    })
    it('同名冲突 → 加 " 副本"', () => {
      expect(uniqueName('foo.md', new Set(['foo.md']))).toBe('foo 副本.md')
    })
    it('原名 + 副本 都已存在 → "副本 2" / "副本 3" 递增', () => {
      expect(uniqueName('foo.md', new Set(['foo.md', 'foo 副本.md']))).toBe('foo 副本 2.md')
      expect(uniqueName('foo.md', new Set(['foo.md', 'foo 副本.md', 'foo 副本 2.md']))).toBe('foo 副本 3.md')
    })
    it('目录(无扩展名)同样规则', () => {
      expect(uniqueName('docs', new Set(['docs']))).toBe('docs 副本')
      expect(uniqueName('docs', new Set(['docs', 'docs 副本']))).toBe('docs 副本 2')
    })
    it('非 .md 扩展名(.png)保留扩展名', () => {
      expect(uniqueName('pic.png', new Set(['pic.png']))).toBe('pic 副本.png')
    })
  })
})
