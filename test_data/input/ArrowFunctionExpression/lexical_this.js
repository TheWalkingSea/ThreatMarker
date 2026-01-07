// Arrow functions capture 'this' lexically
var obj = {
    value: 100,
    regularFunc: function() {
        // Regular function has its own 'this'
        var arrowFunc = () => {
            // Arrow function captures 'this' from regularFunc
            return this.value;
        };
        return arrowFunc();
    }
};

var result = obj.regularFunc();
result;
