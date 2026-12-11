-- What Adroit suggests for writing a prompt. It runs before the user's own
-- configuration, which may change any of it.
local o = vim.o
o.showmode = false
o.ruler = false
o.laststatus = 0
o.cmdheight = 0
o.shortmess = o.shortmess .. "IcF"
o.number = false
o.relativenumber = false
o.signcolumn = "no"
o.foldcolumn = "0"
o.cursorline = false
o.wrap = true
o.linebreak = true
o.swapfile = false
vim.opt.fillchars:append({ eob = " " })

-- `reading` when it holds text to read rather than a prompt to write;
-- `background`, when given, how light the window it is drawn in is.
local channel, reading, background = ...
if type(background) == "string" then
  o.background = background
end

-- `:Adroit prompt.send` asks the window for its action.
vim.api.nvim_create_user_command("Adroit", function(cmd)
  vim.rpcnotify(channel, "adroit_action", cmd.args)
end, { nargs = 1, desc = "Ask Adroit's window for an action" })

if reading then
  vim.keymap.set("n", "q", "<Cmd>Adroit reader.leave<CR>", { desc = "Leave the reader" })
  vim.keymap.set("n", "<Esc>", "<Cmd>Adroit reader.leave<CR>", { desc = "Leave the reader" })
  return
end

vim.keymap.set({ "i", "n" }, "<C-CR>", "<Cmd>Adroit prompt.send<CR>", { desc = "Send the prompt" })
vim.keymap.set({ "i", "n" }, "<D-CR>", "<Cmd>Adroit prompt.send<CR>", { desc = "Send the prompt" })
vim.keymap.set("n", "<Esc>", "<Cmd>Adroit prompt.leave<CR>", { desc = "Leave the prompt" })

-- A prompt is written from the start, as in a text field.
vim.api.nvim_create_autocmd("UIEnter", { once = true, command = "startinsert!" })

-- How many screen lines the text takes, for the window to draw no more and
-- no fewer, blank lines included.
local function tell_height()
  local height = vim.api.nvim_win_text_height(0, {}).all
  vim.rpcnotify(channel, "adroit_height", height)
end
vim.api.nvim_create_autocmd(
  { "UIEnter", "TextChanged", "TextChangedI", "TextChangedP", "VimResized", "WinResized" },
  { callback = tell_height }
)

-- A completion is chosen before it is written, as in a text field.
o.completeopt = "menuone,noinsert"

-- The word before the cursor, when it starts as a completion does (`/`, `@`
-- and the like), is told to the window with where it starts, for it to
-- offer what completes it; each once.
local told_word
local function tell_word()
  local before = vim.api.nvim_get_current_line():sub(1, vim.fn.col(".") - 1)
  local start = before:find("%S*$")
  local word = before:sub(start)
  local now = word:match("^%p") and (start .. ":" .. word) or nil
  if now and now ~= told_word then
    vim.rpcnotify(channel, "adroit_complete", word, start - 1)
  end
  told_word = now
end
vim.api.nvim_create_autocmd({ "TextChangedI", "TextChangedP" }, { callback = tell_word })
