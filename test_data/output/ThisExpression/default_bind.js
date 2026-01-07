var obj = {
  val: 42,
  getVal: function() {
    return this.val + " is the value";
  }
};

var unbindedfunc = function() {
    return this.val + " is the value";
};

// `this` is tainted!
unbindedfunc();