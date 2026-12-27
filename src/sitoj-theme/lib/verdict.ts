// Hydro STATUS codes. Never translate free-form code, input or diagnostic text.
export const verdicts: Record<number, string> = {
    0: '排队中', 1: '已通过 AC', 2: '答案错误 WA', 3: '超出时间限制 TLE',
    4: '超出内存限制 MLE', 5: '超出输出限制 OLE', 6: '运行错误 RE',
    7: '编译错误 CE', 8: '系统错误 SE', 9: '已取消', 10: '未知错误',
    11: '被挑战成功', 20: '评测中', 21: '编译中', 22: '准备评测',
    30: '已忽略', 31: '格式错误 PE', 32: '挑战成功', 33: '挑战失败',
};
export const pending = (n: number) => [0, 20, 21, 22].includes(n);
export const verdict = (n: number) => verdicts[n] || '暂无结果';
