from pathlib import Path

path = Path(r'd:/IT/Ancien PC/App/HubMarketing/hubmarketing-ui/dist/assets/index-BhNwde05.js')
text = path.read_text(encoding='utf-8', errors='replace').splitlines()
idx = [i for i, line in enumerate(text) if 'productCmupByRef' in line]
print('count=', len(idx))
for i in idx:
    line = text[i]
    pos = line.find('productCmupByRef')
    print('line', i + 1, 'pos', pos)
    start = max(0, pos - 150)
    end = pos + 200
    print(line[start:end])
    print('---')

for i, line in enumerate(text):
    if 'const productCmupByRef' in line or 'productCmupByRef=' in line:
        print('decl line', i + 1, line[:400])
