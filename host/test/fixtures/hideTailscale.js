// Windows gives every new process the real ProgramFiles, so only the process itself can change it.
process.env.ProgramFiles = __dirname;
