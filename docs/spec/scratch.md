# Scratch sessions

A new-session draft with no folder chosen starts in the machine's scratch
folder. The picker offers a scratch draft, shell or Neovim terminal without
requiring a project. Opening a draft does not create the folder; using it for
a session or terminal does. Starting without a project never chooses a recent
project implicitly.

The settings file's top-level `scratch_dir` is an absolute directory, or a
path under `~/` on the machine. Empty, the default, uses
`$XDG_DATA_HOME/adroit-next/scratch`, or `~/.local/share/adroit-next/scratch`
when that variable names no absolute directory. For an
[environment](environments.md) other than the default one, the default is
`adroit-next/environments/<id>/scratch` in the same place. New uses read the setting
again. The machine's General settings change it, writing it into the
settings file. Adroit creates a missing folder privately and preserves the contents
and permissions of an existing one.

The tree gathers scratch work under Scratch after the projects, including
repositories nested in the scratch folder. Throwaway work outside version
control in the machine's temporary directories also belongs there while it
runs. A repository in a temporary directory stays with the projects. Grouping
never changes which repository supplies a session's changes and history.
