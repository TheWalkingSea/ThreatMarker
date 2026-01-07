// Template literal with tainted expression
var name = "Alice";
var message = `Hello ${name}, you are ${window.age} years old`;
message;
