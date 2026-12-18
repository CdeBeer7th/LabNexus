python3 -c "
import json

def nb_to_py(nb_path):
    with open(nb_path) as f:
        nb = json.load(f)
    parts = []
    for cell in nb['cells']:
        source = cell['source']
        if isinstance(source, list):
            source_str = ''.join(source)
        else:
            source_str = source
        lines = source_str.splitlines()
        if cell['cell_type'] == 'code':
            parts.append('# %%')
            parts.extend(lines)
        elif cell['cell_type'] == 'markdown':
            parts.append('# %% [markdown]')
            parts.extend('# ' + line for line in lines)
        parts.append('')
    return '\n'.join(parts)

notebooks = [
    '/home/cdb/workspaces/labnexus_server/files/notebooks/v2/Basic.ipynb',
    '/home/cdb/workspaces/labnexus_server/files/notebooks/v2/KineticModelling.ipynb',
    '/home/cdb/workspaces/labnexus_server/files/notebooks/v2/KineticModellingCOPASI.ipynb',
    '/home/cdb/workspaces/labnexus_server/files/notebooks/v1/CreateEnzymeML.ipynb',
    '/home/cdb/workspaces/labnexus_server/files/notebooks/v1/ValidateEnzymeML.ipynb',
]

for nb_path in notebooks:
    py_path = nb_path.replace('.ipynb', '.py')
    content = nb_to_py(nb_path)
    # Print delimiter so we can capture each file's content
    print(f'===FILE:{py_path}===')
    print(content)
    print(f'===END===')